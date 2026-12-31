import { Router } from "express";
import { createHash, randomInt } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { hashPassword } from "../lib/auth.js";
import { queueApproval } from "../lib/approval-request.js";
import { canBypassApproval } from "../lib/auth.js";
import { roles, moduleAccess } from "../middleware/auth.js";
import { ROLE_MODULES, publicUser } from "../lib/access.js";
import { ensureCompany, ensureCustomerNumbers, nextCustomerNumber } from "../lib/sequence.js";
import { buildCustomerStatementPdf } from "../lib/pdf.js";
import { cacheDel, destroyUserSessions } from "../lib/redis.js";
import { customerOutstanding } from "../lib/credit.js";
import { computeVatTotals, orderMoneyTotals, sumSaleLines } from "../lib/vat-totals.js";
import { zEmail } from "../lib/sanitize.js";

export const directoryRouter = Router();

/** Returns new email, undefined if unchanged, or `{ error }`. */
async function resolveEmailPatch(
  existing: { id: string; email: string },
  raw: unknown,
): Promise<string | undefined | { error: string }> {
  if (raw === undefined) return undefined;
  const parsed = zEmail().safeParse(raw);
  if (!parsed.success) return { error: "Valid email required" };
  if (parsed.data === existing.email) return undefined;
  const clash = await prisma.user.findFirst({
    where: { email: parsed.data, id: { not: existing.id } },
  });
  if (clash) return { error: "Email already in use" };
  return parsed.data;
}

directoryRouter.get("/customers", moduleAccess("customers", "sales"), async (_req, res) => {
  await ensureCustomerNumbers();
  const customers = await prisma.customer.findMany({
    include: { orders: { include: { lines: true, payments: true } } },
    orderBy: { name: "asc" },
  });
  res.json(
    customers.map((c) => {
      const owed = c.orders
        .filter((o) => o.status !== "DRAFT" && o.status !== "CANCELLED")
        .reduce((s, o) => {
          const net = o.lines.reduce((n, l) => n + l.qty * l.salePrice, 0);
          const gross = net * (1 + o.vatRate);
          const paid = o.payments.reduce((p, x) => p + x.amount, 0);
          return s + Math.max(0, gross - paid);
        }, 0);
      return { ...c, orders: undefined, outstanding: Math.round(owed * 100) / 100 };
    })
  );
});

directoryRouter.get("/customers/:id/credit", moduleAccess("customers", "sales"), async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { id: req.params.id } });
  if (!c) return res.status(404).json({ error: "Customer not found" });
  const outstanding = await customerOutstanding(c.id);
  const available = c.creditLimit > 0 ? Math.max(0, Math.round((c.creditLimit - outstanding) * 100) / 100) : null;
  const blocked = c.creditLimit > 0 && outstanding >= c.creditLimit;
  res.json({ customerId: c.id, creditLimit: c.creditLimit, outstanding, available, blocked, paymentTerms: c.paymentTerms });
});

directoryRouter.get("/customers/:id", moduleAccess("customers", "sales"), async (req, res) => {
  const c = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: {
      invoices: {
        include: {
          salesperson: { select: { id: true, name: true } },
          order: { include: { lines: true, payments: true } },
        },
        orderBy: { issuedAt: "desc" },
      },
      orders: {
        include: { lines: true, payments: true, salesperson: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!c) return res.status(404).json({ error: "Customer not found" });
  const invoices = c.invoices.map((inv) => {
    const net = inv.order.lines.reduce((s, l) => s + l.qty * l.salePrice, 0);
    const vat = Math.round(net * inv.vatRate * 100) / 100;
    const paid = inv.order.payments.reduce((s, p) => s + p.amount, 0);
    const credit = inv.order.payments.filter((p) => p.method === "CREDIT_NOTE").reduce((s, p) => s + p.amount, 0);
    return {
      id: inv.id,
      number: inv.number,
      orderId: inv.orderId,
      orderNumber: inv.order.number,
      issuedAt: inv.issuedAt,
      dueAt: inv.dueAt,
      status: inv.status,
      salesperson: inv.salesperson,
      totals: { net, vat, gross: net + vat, paid, credit, balance: net + vat - paid },
      payments: inv.order.payments,
    };
  });
  const outstanding = Math.round(invoices.reduce((s, inv) => s + Math.max(0, inv.totals.balance), 0) * 100) / 100;
  res.json({
    ...c,
    invoices,
    orders: c.orders.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      createdAt: o.createdAt,
      salesperson: o.salesperson,
    })),
    outstanding,
  });
});

directoryRouter.get("/customers/:id/statement.pdf", moduleAccess("customers", "sales"), async (req, res) => {
  const c = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: {
      invoices: {
        include: { order: { include: { lines: true, payments: true } } },
        orderBy: { issuedAt: "asc" },
      },
    },
  });
  if (!c) return res.status(404).json({ error: "Customer not found" });
  const { setting } = await ensureCompany();
  let running = 0;
  let invoiced = 0;
  let paid = 0;
  const lines: { date: Date; document: string; debit: number; credit: number; balance: number }[] = [];
  for (const inv of c.invoices) {
    const net = inv.order.lines.reduce((s, l) => s + l.qty * l.salePrice, 0);
    const gross = net + Math.round(net * inv.vatRate * 100) / 100;
    invoiced += gross;
    running += gross;
    lines.push({ date: inv.issuedAt, document: inv.number, debit: gross, credit: 0, balance: running });
    for (const pay of inv.order.payments) {
      paid += pay.amount;
      running -= pay.amount;
      lines.push({
        date: pay.createdAt,
        document: pay.reference || pay.method,
        debit: 0,
        credit: pay.amount,
        balance: running,
      });
    }
  }
  const buf = await buildCustomerStatementPdf({
    customer: c,
    asOf: new Date(),
    outstanding: Math.round(Math.max(0, running) * 100) / 100,
    invoiced: Math.round(invoiced * 100) / 100,
    paid: Math.round(paid * 100) / 100,
    lines,
    company: {
      name: setting.companyName,
      legalName: setting.legalName,
      phone: setting.phone,
      email: setting.email,
      address: setting.address,
      mpesaPaybill: setting.mpesaPaybill,
      mpesaAccount: setting.mpesaAccount,
    },
  });
  const slug = c.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "customer";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${slug}-statement.pdf"`);
  res.send(buf);
});

directoryRouter.post("/customers", moduleAccess("customers", "sales"), async (req, res) => {
  const customerNumber = await nextCustomerNumber();
  const c = await prisma.customer.create({
    data: {
      customerNumber,
      name: req.body.name,
      phone: req.body.phone,
      email: req.body.email,
      kraPin: req.body.kraPin,
      creditLimit: Number(req.body.creditLimit || 0),
      paymentTerms: req.body.paymentTerms || "COD",
      notes: req.body.notes,
    },
  });
  await audit(req, { entity: "Customer", entityId: c.id, action: "CREATE", newValue: c });
  res.status(201).json(c);
});

directoryRouter.patch("/customers/:id", moduleAccess("customers", "sales"), async (req, res) => {
  const existing = await prisma.customer.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Not found" });
  const proposed = {
    name: req.body.name ?? existing.name,
    phone: req.body.phone ?? existing.phone,
    email: req.body.email ?? existing.email,
    kraPin: req.body.kraPin ?? existing.kraPin,
    creditLimit: req.body.creditLimit != null ? Number(req.body.creditLimit) : existing.creditLimit,
    paymentTerms: req.body.paymentTerms ?? existing.paymentTerms,
    notes: req.body.notes ?? existing.notes,
  };
  const changed = JSON.stringify(proposed) !== JSON.stringify({
    name: existing.name,
    phone: existing.phone,
    email: existing.email,
    kraPin: existing.kraPin,
    creditLimit: existing.creditLimit,
    paymentTerms: existing.paymentTerms,
    notes: existing.notes,
  });
  if (!changed) return res.json(existing);

  if (!canBypassApproval(req.user!.role)) {
    const creditOnly =
      proposed.creditLimit !== existing.creditLimit &&
      proposed.name === existing.name &&
      proposed.phone === existing.phone &&
      proposed.email === existing.email &&
      proposed.kraPin === existing.kraPin &&
      proposed.paymentTerms === existing.paymentTerms &&
      proposed.notes === existing.notes &&
      proposed.creditLimit > existing.creditLimit;
    if (creditOnly) {
      if (await queueApproval(req, res, {
        type: "CREDIT_OVERRIDE",
        entity: "Customer",
        entityId: existing.id,
        oldValue: { creditLimit: existing.creditLimit },
        newValue: { creditLimit: proposed.creditLimit },
        reason: req.body.reason || "Increase credit limit",
      })) return;
    } else if (await queueApproval(req, res, {
      type: "EDIT_CUSTOMER",
      entity: "Customer",
      entityId: existing.id,
      oldValue: existing,
      newValue: proposed,
      reason: String(req.body.reason || `Update customer ${existing.name}`),
    })) return;
  }

  const next = await prisma.customer.update({
    where: { id: existing.id },
    data: proposed,
  });
  await audit(req, { entity: "Customer", entityId: next.id, action: "UPDATE", oldValue: existing, newValue: next });
  res.json(next);
});

directoryRouter.delete("/customers/:id", moduleAccess("customers", "sales"), async (req, res) => {
  const existing = await prisma.customer.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Not found" });
  const used = await prisma.order.count({ where: { customerId: existing.id } });
  if (used) return res.status(400).json({ error: "This customer has sales orders. They cannot be deleted." });
  if (await queueApproval(req, res, {
    type: "DELETE_CUSTOMER",
    entity: "Customer",
    entityId: existing.id,
    oldValue: existing,
    newValue: { deleted: true },
    reason: String(req.body?.reason || `Remove customer ${existing.name}`),
  })) return;
  await prisma.customer.delete({ where: { id: existing.id } });
  await audit(req, { entity: "Customer", entityId: existing.id, action: "DELETE", oldValue: existing });
  res.json({ ok: true });
});

directoryRouter.get("/vendors/dashboard", moduleAccess("vendors", "procurement", "finance"), async (_req, res) => {
  const vendors = await prisma.vendor.findMany();
  const openPOs = await prisma.purchaseOrder.count({
    where: { status: { in: ["ORDERED", "PARTIAL"] } },
  });
  const bills = await prisma.vendorBill.findMany();
  const apOpen = Math.round(bills.reduce((s, b) => s + Math.max(0, b.gross - b.paid), 0) * 100) / 100;
  const openBills = bills.filter((b) => b.gross - b.paid > 0.01).length;
  const oem = vendors.filter((v) => v.oem).length;
  const avgLead = vendors.length
    ? Math.round(vendors.reduce((s, v) => s + (v.leadDays || 0), 0) / vendors.length)
    : 0;
  res.json({
    total: vendors.length,
    oem,
    aftermarket: vendors.length - oem,
    avgLead,
    openPOs,
    apOpen,
    openBills,
  });
});

directoryRouter.get("/vendors", moduleAccess("vendors", "procurement"), async (_req, res) => {
  const vendors = await prisma.vendor.findMany({ orderBy: { name: "asc" } });
  const bills = await prisma.vendorBill.findMany({ select: { vendorId: true, gross: true, paid: true } });
  const openPo = await prisma.purchaseOrder.groupBy({
    by: ["vendorId"],
    where: { status: { in: ["ORDERED", "PARTIAL"] } },
    _count: { _all: true },
  });
  const poMap = Object.fromEntries(openPo.map((r) => [r.vendorId, r._count._all]));
  const apMap: Record<string, number> = {};
  for (const b of bills) {
    apMap[b.vendorId] = (apMap[b.vendorId] || 0) + Math.max(0, b.gross - b.paid);
  }
  res.json(
    vendors.map((v) => ({
      ...v,
      openPOs: poMap[v.id] || 0,
      apBalance: Math.round((apMap[v.id] || 0) * 100) / 100,
    })),
  );
});

directoryRouter.get("/vendors/:id", moduleAccess("vendors", "procurement", "finance"), async (req, res) => {
  const v = await prisma.vendor.findUnique({
    where: { id: req.params.id },
    include: {
      purchases: {
        orderBy: { createdAt: "desc" },
        take: 25,
        include: { lines: true, receipts: { include: { lines: true } } },
      },
      bills: {
        orderBy: { createdAt: "desc" },
        include: { payments: true, purchase: { select: { number: true } } },
      },
    },
  });
  if (!v) return res.status(404).json({ error: "Vendor not found" });
  const completed = v.purchases.filter((p) => p.status === "RECEIVED" || p.status === "PARTIAL");
  let leadSum = 0;
  let leadCount = 0;
  for (const po of completed) {
    const firstReceipt = po.receipts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    if (firstReceipt) {
      leadSum += Math.max(0, Math.floor((firstReceipt.createdAt.getTime() - po.createdAt.getTime()) / 86400000));
      leadCount += 1;
    }
  }
  const apBalance = Math.round(v.bills.reduce((s, b) => s + Math.max(0, b.gross - b.paid), 0) * 100) / 100;
  const totalSpend = Math.round(v.bills.reduce((s, b) => s + b.gross, 0) * 100) / 100;
  const openPOs = v.purchases.filter((p) => ["ORDERED", "PARTIAL"].includes(p.status)).length;
  res.json({
    ...v,
    stats: {
      orders: v.purchases.length,
      openPOs,
      apBalance,
      totalSpend,
      avgLeadDays: leadCount ? Math.round(leadSum / leadCount) : null,
    },
    bills: v.bills.map((b) => ({
      id: b.id,
      number: b.number,
      status: b.status,
      gross: b.gross,
      paid: b.paid,
      balance: Math.round(Math.max(0, b.gross - b.paid) * 100) / 100,
      createdAt: b.createdAt,
      purchaseNumber: b.purchase?.number || null,
      payments: b.payments,
    })),
    purchases: v.purchases.map((p) => ({
      id: p.id,
      number: p.number,
      status: p.status,
      createdAt: p.createdAt,
      lineCount: p.lines.length,
    })),
  });
});

directoryRouter.post("/vendors", moduleAccess("vendors", "procurement"), async (req, res) => {
  const v = await prisma.vendor.create({
    data: {
      name: req.body.name,
      phone: req.body.phone,
      leadDays: Number(req.body.leadDays || 7),
      oem: Boolean(req.body.oem),
    },
  });
  await audit(req, { entity: "Vendor", entityId: v.id, action: "CREATE", newValue: v });
  res.status(201).json(v);
});

directoryRouter.patch("/vendors/:id", moduleAccess("vendors", "procurement"), async (req, res) => {
  const existing = await prisma.vendor.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Vendor not found" });
  const v = await prisma.vendor.update({
    where: { id: existing.id },
    data: {
      name: req.body.name != null ? String(req.body.name) : undefined,
      phone: req.body.phone != null ? String(req.body.phone) : undefined,
      leadDays: req.body.leadDays != null ? Number(req.body.leadDays) : undefined,
      oem: req.body.oem != null ? Boolean(req.body.oem) : undefined,
    },
  });
  await audit(req, { entity: "Vendor", entityId: v.id, action: "UPDATE", oldValue: existing, newValue: v });
  res.json(v);
});

directoryRouter.get("/users", moduleAccess("hr", "staff"), async (_req, res) => {
  const users = await prisma.user.findMany({
    select: { id: true, name: true, email: true, role: true, department: true, modules: true, phone: true, monthlyTarget: true, commissionRate: true, active: true, salary: true, jobTitle: true, nationalId: true, hireDate: true, branchId: true, branch: { select: { name: true, code: true } } },
    orderBy: { name: "asc" },
  });
  res.json(users.map((u) => ({ ...publicUser(u), ...u, modules: publicUser(u).modules })));
});

directoryRouter.post("/users", moduleAccess("hr", "staff"), async (req, res) => {
  const { hashPassword } = await import("../lib/auth.js");
  const email = String(req.body.email || "").toLowerCase();
  if (!email || !req.body.name || !req.body.password) return res.status(400).json({ error: "Name, email and password required" });
  const role = String(req.body.role || "SALES");
  if (role === "SUPER_ADMIN" && req.user!.role !== "SUPER_ADMIN") return res.status(403).json({ error: "Only Super Admin can create that role" });
  const modules = Array.from(new Set(["dashboard", ...(Array.isArray(req.body.modules) ? req.body.modules : ROLE_MODULES[role] || [])]));
  const user = await prisma.user.create({
    data: {
      name: req.body.name,
      email,
      phone: req.body.phone,
      role,
      department: String(req.body.department || "Operations"),
      modules: JSON.stringify(modules),
      passwordHash: await hashPassword(String(req.body.password)),
      monthlyTarget: Number(req.body.monthlyTarget || 0),
      commissionRate: Number(req.body.commissionRate || 0.03),
      salary: Number(req.body.salary || 0),
      jobTitle: req.body.jobTitle || undefined,
      hireDate: req.body.hireDate ? new Date(req.body.hireDate) : undefined,
      branchId: req.body.branchId || undefined,
    },
  });
  await audit(req, { entity: "User", entityId: user.id, action: "CREATE", newValue: { email, role, department: user.department, modules } });
  res.status(201).json(publicUser(user));
});

directoryRouter.patch("/users/:id", moduleAccess("hr", "staff"), async (req, res) => {
  const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Not found" });
  if (existing.role === "SUPER_ADMIN" && req.user!.role !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "You cannot edit Super Admin" });
  }
  const nextRole = req.body.role ? String(req.body.role) : undefined;
  if (nextRole === "SUPER_ADMIN" && req.user!.role !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "Only Super Admin can assign that role" });
  }
  const emailNext = await resolveEmailPatch(existing, req.body.email);
  if (emailNext && typeof emailNext === "object") {
    return res.status(emailNext.error === "Email already in use" ? 409 : 400).json({ error: emailNext.error });
  }
  const emailField = typeof emailNext === "string" ? { email: emailNext } : {};
  const sensitive: Record<string, unknown> = {};
  if (req.body.salary != null && Number(req.body.salary) !== existing.salary) sensitive.salary = Number(req.body.salary);
  if (req.body.commissionRate != null && Number(req.body.commissionRate) !== existing.commissionRate) {
    sensitive.commissionRate = Number(req.body.commissionRate);
  }
  if (typeof req.body.active === "boolean" && req.body.active === false && existing.active) sensitive.active = false;
  if (Object.keys(sensitive).length && await queueApproval(req, res, {
    type: "USER_SENSITIVE",
    entity: "User",
    entityId: existing.id,
    oldValue: { salary: existing.salary, commissionRate: existing.commissionRate, active: existing.active },
    newValue: sensitive,
    reason: String(req.body.reason || `Change pay or access for ${existing.name}`),
  })) {
    await prisma.user.update({
      where: { id: existing.id },
      data: {
        ...emailField,
        name: req.body.name ?? undefined,
        monthlyTarget: req.body.monthlyTarget != null ? Number(req.body.monthlyTarget) : undefined,
        role: req.body.role || undefined,
        department: req.body.department ?? undefined,
        modules: Array.isArray(req.body.modules) ? JSON.stringify(Array.from(new Set(["dashboard", ...req.body.modules]))) : undefined,
        phone: req.body.phone ?? undefined,
        jobTitle: req.body.jobTitle ?? undefined,
        nationalId: req.body.nationalId ?? undefined,
        hireDate: req.body.hireDate === "" || req.body.hireDate === null ? null : req.body.hireDate ? new Date(req.body.hireDate) : undefined,
        branchId: req.body.branchId === "" ? null : req.body.branchId ?? undefined,
      },
    });
    if (emailField.email) await destroyUserSessions(existing.id);
    return;
  }
  const next = await prisma.user.update({
    where: { id: existing.id },
    data: {
      ...emailField,
      name: req.body.name ?? undefined,
      monthlyTarget: req.body.monthlyTarget != null ? Number(req.body.monthlyTarget) : undefined,
      commissionRate: req.body.commissionRate != null ? Number(req.body.commissionRate) : undefined,
      active: typeof req.body.active === "boolean" ? req.body.active : undefined,
      role: req.body.role || undefined,
      department: req.body.department ?? undefined,
      modules: Array.isArray(req.body.modules) ? JSON.stringify(Array.from(new Set(["dashboard", ...req.body.modules]))) : undefined,
      phone: req.body.phone ?? undefined,
      salary: req.body.salary != null ? Number(req.body.salary) : undefined,
      jobTitle: req.body.jobTitle ?? undefined,
      nationalId: req.body.nationalId ?? undefined,
      hireDate: req.body.hireDate === "" || req.body.hireDate === null ? null : req.body.hireDate ? new Date(req.body.hireDate) : undefined,
      branchId: req.body.branchId === "" ? null : req.body.branchId ?? undefined,
    },
  });
  await cacheDel(`user:acl:${next.id}`);
  if (emailField.email || req.body.role || req.body.modules || req.body.active === false) await destroyUserSessions(next.id);
  await audit(req, {
    entity: "User",
    entityId: next.id,
    action: "UPDATE",
    oldValue: { email: existing.email, role: existing.role, modules: existing.modules },
    newValue: { email: next.email, role: next.role, modules: next.modules },
  });
  res.json({ ...publicUser(next), active: next.active, salary: next.salary, monthlyTarget: next.monthlyTarget, commissionRate: next.commissionRate, branchId: next.branchId });
});

directoryRouter.post("/users/:id/reset-code", moduleAccess("hr", "staff"), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "Employee not found" });
  const code = String(randomInt(100000, 999999));
  await prisma.user.update({
    where: { id: user.id },
    data: { resetToken: createHash("sha256").update(code).digest("hex"), resetExpires: new Date(Date.now() + 30 * 60 * 1000) },
  });
  await audit(req, { entity: "User", entityId: user.id, action: "ISSUE_RESET_CODE" });
  res.json({ code, expiresInMinutes: 30 });
});

directoryRouter.post("/users/:id/temp-password", moduleAccess("hr", "staff"), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "Employee not found" });
  if (user.role === "SUPER_ADMIN" && req.user!.role !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "You cannot reset Super Admin" });
  }
  const password = `Mte@${randomInt(100000, 999999)}`;
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), resetToken: null, resetExpires: null } });
  await destroyUserSessions(user.id);
  await audit(req, { entity: "User", entityId: user.id, action: "TEMP_PASSWORD" });
  res.json({ password });
});
