import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Boxes, Lock, Package, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ImportButton } from "../components/ImportButton";
import { Register, useListSort } from "../components/register";
import { MobileFilters } from "../components/filters";
import { EmptyRow, ExportButtons, Modal, MteSelect, PageHeader, Pager, Stat, StatGrid, mapSelectOptions, useCreateOpen, useQueryState } from "../components/ui";
import { MasterRecordCol, MasterRecordPrimary, MasterRecordRow } from "../components/MasterRecordRow";
import { ModuleReportsPanel } from "../components/ModuleReportsPanel";
import { InvDash, InventoryMovements, InventoryOverview, InventoryWarehouses } from "./inventory/InventoryPanels";
import { canModule } from "../lib/access";
import { api, money } from "../lib/api";
import { useAuth } from "../lib/auth";
import { usePager } from "../lib/pager";
import { PRODUCT_MASTER_HEADERS, productMasterCsvRow } from "../lib/product-master";
import { storeCodeFromBinPath } from "../lib/part-catalog";
import { flattenWarehouseBins, type WarehouseTree } from "../lib/warehouse-bins";

const INVENTORY_SECTIONS = [
  { id: "overview", label: "Dashboard" },
  { id: "products", label: "Item master" },
  { id: "movements", label: "Movements" },
  { id: "reports", label: "Inventory reports" },
  { id: "reorder", label: "Reorder planning" },
  { id: "warehouses", label: "Warehouses" },
  { id: "dispatch", label: "Dispatch", to: "/dispatch" },
  { id: "analytics", label: "Analytics", to: "/reports?hub=executive" },
  { id: "audit", label: "Audit", to: "/audit" },
] as const;
type InventorySection = (typeof INVENTORY_SECTIONS)[number]["id"];

type InvTab = "all" | "low" | "out" | "dead";

type Product = {
  id: string;
  sku: string;
  oemNumber: string;
  name: string;
  category: string;
  binLocation: string;
  warehouseBinId?: string | null;
  cost: number;
  salePrice: number;
  qtyOnHand: number;
  reorderLevel: number;
  critical: boolean;
  daysIdle: number;
  lowStock: boolean;
  compat: { machineBrand: string; machineModel: string }[];
  siteStocks?: {
    warehouseSiteId: string;
    qtyOnHand: number;
    binLocation: string;
    warehouseSite?: { code: string; name: string };
  }[];
};

function stockKind(p: Product) {
  if (p.qtyOnHand <= 0) return "out";
  if (p.lowStock || p.qtyOnHand <= p.reorderLevel) return "low";
  return "ok";
}

function shortfall(p: Product) {
  return Math.max(0, (p.reorderLevel || 0) - (p.qtyOnHand || 0));
}

function StockBadge({ product }: { product: Product }) {
  const kind = stockKind(product);
  if (kind === "out") return <span className="status-pill status-pill-danger">Out of stock</span>;
  if (kind === "low") return <span className="status-pill status-pill-warn">Low stock</span>;
  return <span className="status-pill status-pill-ok">In stock</span>;
}

export function Inventory() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [sectionRaw, setSectionRaw] = useQueryState("section", "overview");
  const section = (INVENTORY_SECTIONS.some((s) => s.id === sectionRaw) ? sectionRaw : "overview") as InventorySection;
  const setSection = (next: InventorySection) => setSectionRaw(next);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [tabRaw, setTabRaw] = useQueryState("tab", "all");
  const tab = (["all", "low", "out", "dead"].includes(tabRaw) ? tabRaw : "all") as InvTab;
  const setTab = (next: InvTab) => setTabRaw(next);
  const [open, setOpen] = useCreateOpen();
  const [edit, setEdit] = useState<Product | null>(null);
  const { data = [] } = useQuery({ queryKey: ["parts"], queryFn: () => api<Product[]>("/api/parts") });
  const dash = useQuery({
    queryKey: ["inventory-dashboard"],
    queryFn: () => api<InvDash>("/api/inventory/dashboard"),
  });

  useEffect(() => {
    if (!params.has("section")) {
      const t = params.get("tab");
      if (t === "low" || t === "out" || t === "dead") setSectionRaw(t === "low" || t === "out" ? "reorder" : "products");
      else if (t && t !== "all") setSectionRaw("products");
    }
  }, []);

  useEffect(() => {
    if (section === "reorder" && tab === "all") setTabRaw("low");
  }, [section, tab, setTabRaw]);
  const showCost = user?.role !== "SALES";
  const canBuy = canModule(user, "procurement");

  const categories = useMemo(() => {
    return [...new Set(data.map((p) => p.category).filter(Boolean))].sort();
  }, [data]);

  const stats = useMemo(() => {
    const low = data.filter((p) => stockKind(p) === "low" || stockKind(p) === "out").length;
    const out = data.filter((p) => stockKind(p) === "out").length;
    const dead = data.filter((p) => p.daysIdle >= 60).length;
    const value = data.reduce((s, p) => s + p.qtyOnHand * (showCost ? (p.cost || p.salePrice) : p.salePrice), 0);
    const cats = [...new Set(data.map((p) => p.category).filter(Boolean))].slice(0, 8);
    const byCat = cats.map((c) => data.filter((p) => p.category === c).length);
    const valueBars = cats.map((c) => data.filter((p) => p.category === c).reduce((s, p) => s + p.qtyOnHand * (showCost ? (p.cost || p.salePrice) : p.salePrice), 0));
    const short = data.reduce((s, p) => s + shortfall(p), 0);
    return { products: data.length, low, out, dead, value, byCat, valueBars, short };
  }, [data, showCost]);

  const rows = useMemo(() => {
    return data.filter((p) => {
      const hay = `${p.sku} ${p.oemNumber} ${p.name} ${p.category} ${p.binLocation} ${p.compat.map((c) => `${c.machineBrand} ${c.machineModel}`).join(" ")}`.toLowerCase();
      if (q && !hay.includes(q.toLowerCase())) return false;
      if (category && p.category !== category) return false;
      if (tab === "low") return stockKind(p) === "low" || stockKind(p) === "out";
      if (tab === "out") return stockKind(p) === "out";
      if (tab === "dead") return p.daysIdle >= 60;
      return true;
    });
  }, [data, q, category, tab]);

  const listing = useListSort(rows, [
    { id: "urgent", label: "Most urgent", get: (p) => (stockKind(p) === "out" ? 0 : stockKind(p) === "low" ? 1 : 2) * 1000 + p.qtyOnHand, dir: "asc" },
    { id: "name", label: "Name A–Z", get: (p) => p.name, dir: "asc" },
    { id: "qty", label: "Lowest on hand", get: (p) => p.qtyOnHand, dir: "asc" },
    { id: "idle", label: "Longest idle", get: (p) => p.daysIdle, dir: "desc" },
    { id: "value", label: "Highest value", get: (p) => p.qtyOnHand * (showCost ? (p.cost || p.salePrice) : p.salePrice), dir: "desc" },
    { id: "price", label: "Highest price", get: (p) => p.salePrice, dir: "desc" },
  ], tab === "low" || tab === "out" ? "urgent" : tab === "dead" ? "idle" : "name");
  useEffect(() => {
    listing.setSort(tab === "low" || tab === "out" ? "urgent" : tab === "dead" ? "idle" : "name");
  }, [tab]);
  const pager = usePager(listing.sorted, `${tab}|${q}|${category}|${listing.sort}`, 12, true);

  const headers = [...PRODUCT_MASTER_HEADERS];

  const showCatalog = section === "products" || section === "reorder";

  const movementSeries = useMemo(() => {
    const trend = dash.data?.movementTrend;
    if (trend?.length) return trend;
    const r = dash.data?.receivedToday ?? 0;
    const i = dash.data?.issuedToday ?? 0;
    return [1, 2, 1, 3, 2, r, i, r + i].slice(-14);
  }, [dash.data]);

  const lowOutCount = dash.data ? dash.data.low + dash.data.out : stats.low;
  const filtersActive = Boolean(q || category || tab !== "all");

  return (
    <div className="space-y-4 suite-dash">
      <PageHeader
        eyebrow="Stock"
        title={
          section === "products" || section === "reorder"
            ? "Item master"
            : INVENTORY_SECTIONS.find((s) => s.id === section)?.label || "Inventory"
        }
      />
      <StatGrid cols={6}>
        <Stat
          label="Stock value"
          amount={dash.data?.inventoryValue ?? stats.value}
          icon={Package}
          chart="area"
          series={stats.valueBars.length ? stats.valueBars : movementSeries}
          hint={`${stats.products} SKUs`}
          to="/inventory?section=products"
        />
        <Stat
          label="Available"
          value={String(Math.round(dash.data?.available ?? data.reduce((s, p) => s + p.qtyOnHand, 0)))}
          icon={Boxes}
          chart="bars"
          series={stats.byCat.length ? stats.byCat : movementSeries}
          to="/inventory?section=products"
        />
        <Stat
          label="Reserved"
          value={String(Math.round(dash.data?.reserved ?? 0))}
          icon={Lock}
          chart="meter"
          share={dash.data?.available ? (dash.data.reserved || 0) / Math.max(1, dash.data.available + (dash.data.reserved || 0)) : undefined}
          to="/dispatch"
        />
        <Stat
          label="Low / out"
          value={String(lowOutCount)}
          icon={AlertTriangle}
          chart="ring"
          max={stats.products || 1}
          hint={`${dash.data?.out ?? stats.out} out`}
          to="/inventory?section=reorder"
        />
        <Stat
          label="Received today"
          value={String(Math.round(dash.data?.receivedToday ?? 0))}
          icon={ArrowDownToLine}
          chart="spark"
          series={movementSeries}
          to="/inventory?section=movements"
        />
        <Stat
          label="Issued today"
          value={String(Math.round(dash.data?.issuedToday ?? 0))}
          icon={ArrowUpFromLine}
          chart="spark"
          series={[...movementSeries].reverse()}
          to="/inventory?section=movements"
        />
      </StatGrid>
      {section === "overview" && <InventoryOverview dash={dash.data} />}
      {section === "movements" && <InventoryMovements />}
      {section === "reports" && <ModuleReportsPanel moduleId="inventory" />}
      {section === "warehouses" && <InventoryWarehouses />}

      {showCatalog && (
      <>
      <section className="suite-panel suite-panel-table module-list-suite overflow-hidden">
        <div className="module-list-toolbar">
          <label className="module-search-field">
            <Search size={17} className="module-search-icon" aria-hidden />
            <input
              className="min-w-0 flex-1"
              placeholder="Search products…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <MobileFilters
            title="Filter products"
            onClear={() => { setQ(""); setCategory(""); setTab("all"); }}
            fields={[
              {
                kind: "select",
                label: "Stock level",
                value: tab,
                onChange: (v) => setTab(v as InvTab),
                options: [
                  { value: "all", label: "All products" },
                  { value: "low", label: "Low stock" },
                  { value: "out", label: "Out of stock" },
                  { value: "dead", label: "Dead stock" },
                ],
              },
              {
                kind: "select",
                label: "Category",
                value: category,
                onChange: setCategory,
                options: [{ value: "", label: "All categories" }, ...categories.map((c) => ({ value: c, label: c }))],
              },
            ]}
          />
          <div className="module-toolbar-bottom">
            <div className={`module-filter-group ${filtersActive ? "module-filter-group-active" : ""}`}>
              <span className="module-filter-group-label">Filters</span>
              <div className="module-filter-controls">
                <select className="module-select" value={tab} onChange={(e) => setTab(e.target.value as InvTab)} aria-label="Stock level">
                  <option value="all">All products</option>
                  <option value="low">Low stock</option>
                  <option value="out">Out of stock</option>
                  <option value="dead">Dead stock</option>
                </select>
                <select className="module-select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
                  <option value="">All categories</option>
                  {categories.map((c) => <option key={c}>{c}</option>)}
                </select>
                <button
                  type="button"
                  className="module-filter-reset"
                  disabled={!filtersActive}
                  onClick={() => { setQ(""); setCategory(""); setTab("all"); }}
                >
                  Reset
                </button>
              </div>
            </div>
            <div className="module-toolbar-actions">
              {user?.role !== "SALES" && <ImportButton kind="parts" label="Import products" />}
              <ExportButtons
                title="Products"
                filename="products.csv"
                headers={headers}
                rows={rows.map((p) => productMasterCsvRow(p, showCost))}
              />
              {user?.role !== "SALES" && (
                <button type="button" className="btn-gold" onClick={() => setOpen(true)}><Plus size={16} /> New product</button>
              )}
            </div>
          </div>
        </div>
      <Register
        forceTable
        rows={listing.sorted}
        pager={pager}
        getId={(p) => p.id}
        onOpen={user?.role !== "SALES" ? (p) => setEdit(p) : undefined}
        empty={{
          title: data.length === 0 ? "No products yet — Create one" : tab === "low" ? "Nothing is low" : tab === "out" ? "Nothing is out of stock" : tab === "dead" ? "No idle stock" : "No products match",
          actionLabel: (tab === "low" || tab === "out") && canBuy ? "Raise a purchase" : user?.role !== "SALES" ? "Create one" : undefined,
          to: (tab === "low" || tab === "out") && canBuy ? "/procurement/new" : undefined,
          onAction: !((tab === "low" || tab === "out") && canBuy) && user?.role !== "SALES" ? () => setOpen(true) : undefined,
        }}
        sort={{ value: listing.sort, onChange: listing.setSort, options: listing.options }}
        mobile={{
          title: (p) => p.name,
          subtitle: (p) => p.oemNumber || p.sku,
          status: (p) => <StockBadge product={p} />,
          fields: [
            { label: "Qty", value: (p) => String(p.qtyOnHand), align: "right" },
            { label: "Location", value: (p) => p.binLocation || "—" },
            { label: "Unit price", value: (p) => ksh(showCost ? (p.cost || p.salePrice) : p.salePrice), align: "right" },
          ],
          details: (p) => [
            { label: "Part No", value: p.oemNumber || p.sku },
            { label: "Brand", value: p.compat[0]?.machineBrand || "—" },
            { label: "Category", value: p.category || "—" },
            { label: "Location", value: p.binLocation || "—" },
            { label: "Qty / min", value: `${p.qtyOnHand} / ${p.reorderLevel}`, align: "right" },
            { label: "Total price", value: ksh(p.qtyOnHand * (showCost ? (p.cost || p.salePrice) : p.salePrice)), align: "right" },
          ],
        }}
        action={user?.role !== "SALES" ? <button className="btn-gold" onClick={() => setOpen(true)}><Plus size={16} /> New product</button> : undefined}
      >
      <div className="table-wrap table-keep">
        <table className="invoice product-master-table">
          <thead>
            <tr>
              {PRODUCT_MASTER_HEADERS.map((h) => (
                <th key={h} className={h === "Qty" || h === "Unit Price" || h === "Total Price" ? "num" : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {listing.sorted.length === 0 && (
              <EmptyRow
                cols={PRODUCT_MASTER_HEADERS.length}
                label={data.length === 0 ? "No products yet — Create one" : "No products match."}
                actionLabel={user?.role !== "SALES" ? "Create one" : undefined}
                onAction={() => setOpen(true)}
              />
            )}
            {pager.slice.map((p) => {
              const unit = showCost ? (p.cost || p.salePrice) : p.salePrice;
              const total = Math.round(p.qtyOnHand * unit);
              const brand = p.compat[0]?.machineBrand || "—";
              return (
                <tr
                  key={p.id}
                  className={user?.role !== "SALES" ? "cursor-pointer" : undefined}
                  onClick={() => user?.role !== "SALES" && setEdit(p)}
                >
                  <td className="font-medium">{p.oemNumber || p.sku}</td>
                  <td className="cell-wrap">
                    <h2 className="text-sm font-semibold text-ink">{p.name}</h2>
                    {p.critical && <span className="mt-0.5 inline-block badge bg-red-50 text-red-700">Critical</span>}
                    {shortfall(p) > 0 && <span className="mt-0.5 ml-1 inline-block badge bg-amber-50 text-amber-800">Short {shortfall(p)}</span>}
                  </td>
                  <td className="num font-medium">{p.qtyOnHand}</td>
                  <td className="font-mono text-sm">{p.binLocation || "—"}</td>
                  <td>{brand}</td>
                  <td>{p.category || "—"}</td>
                  <td className="num">{ksh(unit)}</td>
                  <td className="num font-semibold">{ksh(total)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </Register>
      </section>
      </>
      )}
      {open && <ProductForm onClose={() => setOpen(false)} />}
      {edit && <ProductForm product={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ksh(n?: number) {
  return `Ksh ${Math.round(n || 0).toLocaleString("en-KE")}`;
}

function ProductForm({ product, onClose }: { product?: Product; onClose: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const canQty = user?.role === "SUPER_ADMIN";
  const warehouses = useQuery({
    queryKey: ["warehouses"],
    queryFn: () => api<WarehouseTree[]>("/api/inventory/warehouses"),
  });
  const binRows = useMemo(() => flattenWarehouseBins(warehouses.data || []), [warehouses.data]);
  const binOptions = useMemo(
    () => mapSelectOptions(binRows, (b) => b.id, (b) => b.path, (b) => b.hint),
    [binRows],
  );
  const serials = useQuery({
    queryKey: ["serials", product?.id],
    queryFn: () => api<{ id: string; code: string; status: string }[]>(`/api/parts/${product!.id}/serials`),
    enabled: !!product?.id,
  });
  const [serialCode, setSerialCode] = useState("");
  const addSerial = useMutation({
    mutationFn: () => api(`/api/parts/${product!.id}/serials`, { method: "POST", body: JSON.stringify({ code: serialCode }) }),
    onSuccess: () => {
      setSerialCode("");
      qc.invalidateQueries({ queryKey: ["serials", product?.id] });
    },
  });
  const [form, setForm] = useState({
    sku: product?.sku || "",
    name: product?.name || "",
    oemNumber: product?.oemNumber || "",
    category: product?.category || "Hydraulics",
    binLocation: product?.binLocation || "",
    warehouseBinId: product?.warehouseBinId || "",
    cost: product?.cost || 0,
    salePrice: product?.salePrice || 0,
    qtyOnHand: product?.qtyOnHand || 0,
    reorderLevel: product?.reorderLevel || 2,
    machineBrand: product?.compat?.[0]?.machineBrand || "CAT",
    machineModel: product?.compat?.[0]?.machineModel || "",
    reason: "",
  });
  const storeSites = useMemo(
    () => (warehouses.data || []).map((s) => ({ id: s.id, code: s.code, name: s.name })),
    [warehouses.data],
  );
  const binSiteId = useMemo(() => {
    const code = storeCodeFromBinPath(form.binLocation || product?.binLocation || "");
    return storeSites.find((s) => s.code.toUpperCase() === code)?.id || storeSites[0]?.id || "";
  }, [form.binLocation, product?.binLocation, storeSites]);
  const qtyAtBinStore = useMemo(() => {
    if (!product?.siteStocks?.length || !binSiteId) return form.qtyOnHand;
    return product.siteStocks.find((s) => s.warehouseSiteId === binSiteId)?.qtyOnHand ?? 0;
  }, [product?.siteStocks, binSiteId, form.qtyOnHand]);
  const [transfer, setTransfer] = useState({ toSiteId: "", qty: 1, toBinId: "" });
  const transferMut = useMutation({
    mutationFn: () =>
      api("/api/inventory/transfer", {
        method: "POST",
        body: JSON.stringify({
          partId: product!.id,
          fromWarehouseSiteId: binSiteId,
          toWarehouseSiteId: transfer.toSiteId,
          qty: Number(transfer.qty),
          ...(transfer.toBinId ? { toWarehouseBinId: transfer.toBinId } : {}),
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["parts"] });
      setTransfer({ toSiteId: "", qty: 1, toBinId: "" });
      onClose();
    },
  });
  useEffect(() => {
    if (form.warehouseBinId || !form.binLocation || binRows.length === 0) return;
    const match = binRows.find((b) => b.path === form.binLocation);
    if (match) setForm((f) => ({ ...f, warehouseBinId: match.id }));
  }, [binRows, form.binLocation, form.warehouseBinId]);
  const save = useMutation({
    mutationFn: async () => {
      if (!product) {
        return api("/api/parts", {
          method: "POST",
          body: JSON.stringify({
            sku: form.sku,
            oemNumber: form.oemNumber,
            name: form.name,
            category: form.category,
            ...(form.warehouseBinId ? { warehouseBinId: form.warehouseBinId } : { binLocation: form.binLocation }),
            cost: Number(form.cost),
            salePrice: Number(form.salePrice),
            qtyOnHand: 0,
            reorderLevel: Number(form.reorderLevel),
            compat: form.machineModel ? [{ machineBrand: form.machineBrand, machineModel: form.machineModel }] : [],
          }),
        });
      }
      await api(`/api/parts/${product.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: form.name,
          oemNumber: form.oemNumber,
          category: form.category,
          ...(form.warehouseBinId ? { warehouseBinId: form.warehouseBinId } : { binLocation: form.binLocation }),
          cost: Number(form.cost),
          salePrice: Number(form.salePrice),
          reorderLevel: Number(form.reorderLevel),
        }),
      });
      const delta = Number(form.qtyOnHand) - qtyAtBinStore;
      if (canQty && delta !== 0) {
        if (!form.reason.trim()) throw new Error("Reason is required when changing quantity");
        if (!binSiteId) throw new Error("Cannot determine store for this bin");
        await api(`/api/parts/${product.id}/adjust`, {
          method: "POST",
          body: JSON.stringify({
            qty: delta,
            reason: form.reason.trim(),
            type: delta > 0 ? "RECEIPT" : "ADJUSTMENT",
            warehouseSiteId: binSiteId,
          }),
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["parts"] });
      onClose();
    },
  });

  return (
    <Modal wide className="erp-form-modal !max-w-[min(96vw,52rem)]" onClose={onClose}>
      <form
        className="erp-form-modal-body"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <header className="modal-form-head">
          <h2 className="text-xl font-semibold tracking-tight">{product ? "Edit product" : "New product"}</h2>
          <p className="text-sm text-stone-500">Name, SKU, category, bin location, and prices on one line. Add machine fitment below.</p>
        </header>
        <div className="master-record-stack">
        <MasterRecordRow className="master-record-row-product">
          <MasterRecordPrimary
            title={
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Product name"
                required
                aria-label="Product name"
              />
            }
            meta={
              <>
                {!product ? (
                  <input
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    placeholder="SKU"
                    required
                    aria-label="SKU"
                  />
                ) : (
                  <span className="font-mono text-xs">{product.sku}</span>
                )}
                <span aria-hidden>·</span>
                <input
                  value={form.oemNumber}
                  onChange={(e) => setForm({ ...form, oemNumber: e.target.value })}
                  placeholder="OEM / part no."
                  required
                  aria-label="Part number"
                />
              </>
            }
          />
          <MasterRecordCol label="Category">
            <input
              className="master-record-badge"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              required
              aria-label="Category"
            />
          </MasterRecordCol>
          <MasterRecordCol label="Product location (bin)">
            {binOptions.length > 0 ? (
              <MteSelect
                aria-label="Warehouse bin"
                value={form.warehouseBinId}
                onChange={(warehouseBinId) => {
                  const row = binRows.find((b) => b.id === warehouseBinId);
                  setForm({ ...form, warehouseBinId, binLocation: row?.path || form.binLocation });
                }}
                options={binOptions}
                placeholder="Select bin…"
                required
              />
            ) : (
              <input
                className="master-record-bin"
                value={form.binLocation}
                onChange={(e) => setForm({ ...form, binLocation: e.target.value })}
                placeholder="e.g. A-12-03"
                required
                aria-label="Stock location"
              />
            )}
            {warehouses.isLoading && <p className="mt-0.5 text-[10px] text-stone-400">Loading bins…</p>}
            {!warehouses.isLoading && binOptions.length === 0 && (
              <p className="mt-0.5 text-[10px] text-stone-500">
                No bins yet — open <Link to="/inventory?section=warehouses" className="text-gold underline">Warehouses</Link> and sync, or type a location above.
              </p>
            )}
          </MasterRecordCol>
          {user?.role !== "SALES" && (
            <MasterRecordCol label="Unit cost">
              <input type="number" min={0} value={form.cost} onChange={(e) => setForm({ ...form, cost: Number(e.target.value) })} aria-label="Unit cost" />
            </MasterRecordCol>
          )}
          <MasterRecordCol label="Sell price">
            <input type="number" min={0} value={form.salePrice} onChange={(e) => setForm({ ...form, salePrice: Number(e.target.value) })} required aria-label="Selling price" />
          </MasterRecordCol>
          {product ? (
            <MasterRecordCol label={`Qty at ${storeSites.find((s) => s.id === binSiteId)?.name || "store"}`}>
              <input
                type="number"
                value={form.qtyOnHand}
                disabled={!canQty}
                onChange={(e) => setForm({ ...form, qtyOnHand: Number(e.target.value) })}
                aria-label="Quantity at store for current bin"
              />
              <p className="mt-0.5 text-[10px] text-stone-500">Company total: {product.qtyOnHand}</p>
            </MasterRecordCol>
          ) : (
            <MasterRecordCol label="Low stock">
              <input type="number" min={0} value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: Number(e.target.value) })} aria-label="Reorder level" />
            </MasterRecordCol>
          )}
        </MasterRecordRow>
        {!product && (
          <MasterRecordRow className="master-record-row-compact master-record-row-product-compat">
            <MasterRecordCol label="Machine brand" wide>
              <input value={form.machineBrand} onChange={(e) => setForm({ ...form, machineBrand: e.target.value })} placeholder="e.g. CAT" aria-label="Machine brand" />
            </MasterRecordCol>
            <MasterRecordCol label="Machine model" wide>
              <input value={form.machineModel} onChange={(e) => setForm({ ...form, machineModel: e.target.value })} placeholder="Optional" aria-label="Machine model" />
            </MasterRecordCol>
          </MasterRecordRow>
        )}
        </div>
        {product && (product.siteStocks?.length ?? 0) > 0 && (
          <div className="rounded-lg border border-stone-200 bg-stone-50/80 p-3 text-sm">
            <h3 className="font-semibold text-ink">Stock by store</h3>
            <ul className="mt-2 space-y-1">
              {(product.siteStocks || []).map((s) => (
                <li key={s.warehouseSiteId} className="flex justify-between gap-2">
                  <span>{s.warehouseSite?.name || s.warehouseSiteId}</span>
                  <span className="font-medium tabular-nums">{s.qtyOnHand}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {product && user?.role !== "SALES" && storeSites.length > 1 && (
          <div className="space-y-2 rounded-lg border border-amber-100 bg-amber-50/50 p-3">
            <h3 className="font-semibold text-ink">Move stock to another store</h3>
            <p className="text-xs text-stone-600">
              From{" "}
              <strong>{storeSites.find((s) => s.id === binSiteId)?.name || "current bin store"}</strong>. Quantity
              decreases here and increases at the destination.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <label className="text-xs text-stone-500">To store</label>
                <MteSelect
                  aria-label="Destination store"
                  value={transfer.toSiteId}
                  onChange={(toSiteId) => setTransfer((t) => ({ ...t, toSiteId }))}
                  options={storeSites
                    .filter((s) => s.id !== binSiteId)
                    .map((s) => ({ value: s.id, label: s.name, hint: s.code }))}
                  placeholder="Select store…"
                />
              </div>
              <div>
                <label className="text-xs text-stone-500">Qty to move</label>
                <input
                  type="number"
                  min={1}
                  value={transfer.qty}
                  onChange={(e) => setTransfer((t) => ({ ...t, qty: Number(e.target.value) }))}
                />
              </div>
              <div>
                <label className="text-xs text-stone-500">Destination bin (optional)</label>
                <MteSelect
                  aria-label="Destination bin"
                  value={transfer.toBinId}
                  onChange={(toBinId) => setTransfer((t) => ({ ...t, toBinId }))}
                  options={binOptions}
                  placeholder="Optional…"
                  allowEmpty
                />
              </div>
            </div>
            <button
              type="button"
              className="btn-gold"
              disabled={!transfer.toSiteId || transfer.qty <= 0 || transferMut.isPending}
              onClick={() => transferMut.mutate()}
            >
              Transfer stock
            </button>
            {transferMut.error && <p className="text-sm text-red-600">{(transferMut.error as Error).message}</p>}
          </div>
        )}
        {product && canQty && Number(form.qtyOnHand) !== qtyAtBinStore && (
          <div>
            <label>Qty change reason</label>
            <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required placeholder="Why is the quantity changing?" />
          </div>
        )}
        {product && user?.role !== "SALES" && (
          <div className="space-y-2 border-t pt-3">
            <h3 className="font-semibold">Serial numbers</h3>
            <div className="flex gap-2">
              <input className="flex-1" placeholder="Serial code" value={serialCode} onChange={(e) => setSerialCode(e.target.value)} />
              <button type="button" className="btn-gold" disabled={!serialCode.trim() || addSerial.isPending} onClick={() => addSerial.mutate()}>Add</button>
            </div>
            {(serials.data || []).length > 0 && (
              <div className="flex flex-wrap gap-1">
                {serials.data!.map((s) => (
                  <span key={s.id} className={`badge ${s.status === "IN_STOCK" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{s.code} · {s.status.replace(/_/g, " ").toLowerCase()}</span>
                ))}
              </div>
            )}
          </div>
        )}
        {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}
        <div className="modal-form-footer">
          {product && user?.role !== "SALES" && (
            <button
              type="button"
              className="btn-danger mr-auto"
              onClick={() => {
                const reason = prompt("Reason to remove this product") || "";
                if (!reason) return;
                api(`/api/parts/${product.id}`, { method: "DELETE", body: JSON.stringify({ reason }) })
                  .then(() => { qc.invalidateQueries({ queryKey: ["parts"] }); onClose(); })
                  .catch((err) => alert((err as Error).message));
              }}
            >
              Delete
            </button>
          )}
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-gold" disabled={save.isPending}>Save</button>
        </div>
      </form>
    </Modal>
  );
}
