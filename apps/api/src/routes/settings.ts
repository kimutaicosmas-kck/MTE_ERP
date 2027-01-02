import { Router } from "express";
import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { publicLogoUrl } from "../lib/company-brand.js";
import { companyDisplayName, sanitizeCompanyText } from "../lib/company-text.js";
import { ensureCompany } from "../lib/sequence.js";
import { moduleAccess } from "../middleware/auth.js";
import { darajaStatus } from "../lib/daraja.js";

export const settingsRouter = Router();

function keepSecret(value: unknown) {
  if (value == null) return undefined;
  const s = String(value).trim();
  if (!s || s.includes("•") || s === "********") return undefined;
  return s;
}

function publicSetting(setting: any, branches: unknown) {
  const {
    darajaConsumerKey,
    darajaConsumerSecret,
    darajaPasskey,
    darajaSecurityCredential,
    vapidPrivate,
    openaiApiKey,
    ...safe
  } = setting;
  return {
    ...safe,
    companyName: sanitizeCompanyText(safe.companyName) || companyDisplayName(safe.legalName, safe.companyName),
    legalName: companyDisplayName(safe.legalName, safe.companyName),
    logoUrl: publicLogoUrl(safe.logoUrl),
    branches,
    daraja: darajaStatus(setting),
    openaiKeySet: Boolean(openaiApiKey?.trim() || process.env.OPENAI_API_KEY),
  };
}

settingsRouter.get("/", async (_req, res) => {
  const { setting } = await ensureCompany();
  const branches = await prisma.branch.findMany({ orderBy: { name: "asc" } });
  res.json(publicSetting(setting, branches));
});

settingsRouter.patch("/", moduleAccess("settings"), async (req, res) => {
  await ensureCompany();
  const next = await prisma.setting.update({
    where: { id: "default" },
    data: {
      companyName:
        req.body.companyName != null ? sanitizeCompanyText(String(req.body.companyName)) || undefined : undefined,
      legalName: req.body.legalName != null ? sanitizeCompanyText(String(req.body.legalName)) || undefined : undefined,
      address: req.body.address ?? undefined,
      phone: req.body.phone ?? undefined,
      email: req.body.email ?? undefined,
      kraPin: req.body.kraPin ?? undefined,
      vatRate: req.body.vatRate != null ? Number(req.body.vatRate) : undefined,
      currency: req.body.currency ?? undefined,
      invoicePrefix: req.body.invoicePrefix ?? undefined,
      mpesaPaybill: req.body.mpesaPaybill ?? undefined,
      mpesaAccount: req.body.mpesaAccount ?? undefined,
      mpesaTill: req.body.mpesaTill ?? undefined,
      logoUrl: req.body.logoUrl ?? undefined,
      darajaEnv: req.body.darajaEnv ?? undefined,
      darajaType: req.body.darajaType ?? undefined,
      darajaShortcode: req.body.darajaShortcode ?? undefined,
      darajaCallbackUrl: req.body.darajaCallbackUrl ?? undefined,
      darajaInitiator: req.body.darajaInitiator ?? undefined,
      darajaPartyB: req.body.darajaPartyB ?? undefined,
      darajaConsumerKey: keepSecret(req.body.darajaConsumerKey),
      darajaConsumerSecret: keepSecret(req.body.darajaConsumerSecret),
      darajaPasskey: keepSecret(req.body.darajaPasskey),
      darajaSecurityCredential: keepSecret(req.body.darajaSecurityCredential),
      defaultBranchId: req.body.defaultBranchId ?? undefined,
      assistantEnabled: req.body.assistantEnabled ?? undefined,
      openaiModel: req.body.openaiModel ?? undefined,
      openaiApiKey: keepSecret(req.body.openaiApiKey),
    },
  });
  if (next.darajaShortcode && !next.mpesaPaybill) {
    await prisma.setting.update({ where: { id: "default" }, data: { mpesaPaybill: next.darajaShortcode } });
  }
  await audit(req, { entity: "Setting", entityId: next.id, action: "UPDATE", newValue: { ...next, darajaConsumerSecret: undefined, darajaPasskey: undefined, darajaSecurityCredential: undefined } });
  const fresh = await prisma.setting.findUnique({ where: { id: "default" } });
  const branches = await prisma.branch.findMany({ orderBy: { name: "asc" } });
  res.json(publicSetting(fresh, branches));
});

settingsRouter.post("/logo", moduleAccess("settings"), async (req, res) => {
  const data = String(req.body.data || "");
  const name = String(req.body.name || "logo.jpg");
  if (!data.startsWith("data:image/")) return res.status(400).json({ error: "Image file required" });
  const raw = data.split(",")[1];
  if (!raw) return res.status(400).json({ error: "Image file required" });
  const buf = Buffer.from(raw, "base64");
  if (buf.length > 4 * 1024 * 1024) return res.status(400).json({ error: "Logo must be under 4 MB" });
  const ext = name.toLowerCase().endsWith(".png") || data.startsWith("data:image/png") ? "png" : "jpg";
  const dir = join(process.cwd(), "uploads", "brand");
  await mkdir(dir, { recursive: true });
  const file = `company-logo-${Date.now()}.${ext}`;
  await writeFile(join(dir, file), buf);
  const logoUrl = `/uploads/brand/${file}`;
  const next = await prisma.setting.update({ where: { id: "default" }, data: { logoUrl } });
  await audit(req, { entity: "Setting", entityId: next.id, action: "UPDATE_LOGO" });
  res.json({ logoUrl: publicLogoUrl(next.logoUrl) });
});

settingsRouter.get("/branches", async (_req, res) => {
  await ensureCompany();
  res.json(await prisma.branch.findMany({ orderBy: { name: "asc" } }));
});

settingsRouter.post("/branches", moduleAccess("settings"), async (req, res) => {
  const code = String(req.body.code || "").toUpperCase();
  const name = String(req.body.name || "");
  if (!code || !name) return res.status(400).json({ error: "Code and name required" });
  const b = await prisma.branch.create({ data: { code, name, address: req.body.address } });
  await audit(req, { entity: "Branch", entityId: b.id, action: "CREATE", newValue: b });
  res.status(201).json(b);
});

settingsRouter.patch("/branches/:id", moduleAccess("settings"), async (req, res) => {
  const b = await prisma.branch.update({
    where: { id: req.params.id },
    data: {
      name: req.body.name ?? undefined,
      address: req.body.address ?? undefined,
      active: typeof req.body.active === "boolean" ? req.body.active : undefined,
    },
  });
  res.json(b);
});
