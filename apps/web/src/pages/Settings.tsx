import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmDialog, MteSelect, PageHeader, mapSelectOptions, useQueryState } from "../components/ui";
import { Link } from "react-router-dom";
import { canModule } from "../lib/access";
import { api, getToken } from "../lib/api";
import { publicLogoUrl } from "../lib/company-brand";
import { useAuth } from "../lib/auth";
import { AccountPanel } from "./Profile";

export function Settings() {
  const { user } = useAuth();
  const admin = canModule(user, "settings");
  const [tabRaw, setTabRaw] = useQueryState("tab", admin ? "company" : "profile");
  const tab = (["company", "profile", "integrations"].includes(tabRaw) ? tabRaw : admin ? "company" : "profile") as "profile" | "company" | "integrations";
  const settingsTitle = tab === "company" ? "Company" : tab === "integrations" ? "Integrations" : "My profile";

  return (
    <div className="space-y-4 suite-dash">
      <PageHeader eyebrow={admin ? "Company" : "Account"} title={settingsTitle} />
      {admin && tab === "company" ? <CompanySettings /> : null}
      {admin && tab === "integrations" ? <IntegrationsSettings /> : null}
      {(!admin || tab === "profile") ? <AccountPanel /> : null}
    </div>
  );
}

function CompanySettings() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["settings"], queryFn: () => api<any>("/api/settings") });
  const [form, setForm] = useState<any>(null);
  const current = form || data || {};
  const save = useMutation({
    mutationFn: () => api("/api/settings", { method: "PATCH", body: JSON.stringify(current) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
  const addBranch = useMutation({
    mutationFn: (body: Record<string, string>) => api("/api/settings/branches", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });

  async function downloadBackup() {
    const token = getToken();
    const res = await fetch("/api/system/backup", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error("Backup failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mte-erp-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function set(k: string, v: unknown) {
    setForm({ ...current, [k]: v });
  }

  return (
    <>
      <div className="card grid gap-3 sm:grid-cols-2">
        {([
          ["companyName", "Company name"],
          ["legalName", "Legal name"],
          ["address", "Address"],
          ["phone", "Phone"],
          ["email", "Email"],
          ["kraPin", "KRA PIN"],
          ["currency", "Currency"],
          ["invoicePrefix", "Invoice prefix"],
        ] as const).map(([k, label]) => (
          <div key={k}>
            <label>{label}</label>
            <input value={current[k] || ""} onChange={(e) => set(k, e.target.value)} />
          </div>
        ))}
        <div>
          <label>VAT rate</label>
          <input type="number" step="0.01" value={current.vatRate ?? 0.16} onChange={(e) => set("vatRate", Number(e.target.value))} />
        </div>
        <div>
          <label>Default branch</label>
          <MteSelect
            aria-label="Default branch"
            value={current.defaultBranchId || ""}
            onChange={(v) => set("defaultBranchId", v)}
            placeholder="—"
            options={mapSelectOptions(data?.branches || [], (b: { id: string; name: string }) => b.id, (b: { name: string }) => b.name)}
          />
        </div>
        {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}
        <div className="sm:col-span-2 flex justify-end">
          <button className="btn-gold" disabled={save.isPending} onClick={() => save.mutate()}>Save company</button>
        </div>
      </div>

      <div className="card grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <h2 className="font-semibold">Brand &amp; logo</h2>
          <p className="text-sm text-stone-600 mt-1">Shown on quotations, orders, invoices, PDFs, and shared links.</p>
        </div>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-4">
          <img
            src={publicLogoUrl(current.logoUrl)}
            alt="Company logo"
            className="h-14 w-auto max-w-[10rem] object-contain rounded border border-stone-200 bg-white p-1"
          />
          <label className="btn-ghost cursor-pointer">
            Upload logo
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > 4 * 1024 * 1024) {
                  alert("Logo must be under 4 MB");
                  return;
                }
                const data = await new Promise<string>((resolve, reject) => {
                  const r = new FileReader();
                  r.onload = () => resolve(String(r.result));
                  r.onerror = () => reject(new Error("Could not read file"));
                  r.readAsDataURL(file);
                });
                const r = await api<{ logoUrl: string }>("/api/settings/logo", {
                  method: "POST",
                  body: JSON.stringify({ data, name: file.name }),
                });
                setForm({ ...current, logoUrl: r.logoUrl });
                qc.invalidateQueries({ queryKey: ["settings"] });
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>

      <div className="card grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <h2 className="font-semibold">M-Pesa payment details</h2>
          <p className="text-sm text-stone-600 mt-1">Printed on customer documents and PDFs.</p>
        </div>
        {([
          ["mpesaPaybill", "Paybill number"],
          ["mpesaAccount", "Paybill account no."],
          ["mpesaTill", "Till number"],
        ] as const).map(([k, label]) => (
          <div key={k}>
            <label>{label}</label>
            <input value={current[k] || ""} onChange={(e) => set(k, e.target.value)} placeholder="—" />
          </div>
        ))}
        <div className="sm:col-span-2 flex justify-end">
          <button className="btn-gold" disabled={save.isPending} onClick={() => save.mutate()}>Save payment details</button>
        </div>
      </div>

      <div className="card space-y-3">
        <h2 className="font-semibold">Branches</h2>
        <div className="table-wrap">
        <table className="invoice">
          <thead><tr><th>Code</th><th>Name</th><th>Address</th><th>Status</th></tr></thead>
          <tbody>
            {(data?.branches || []).map((b: any) => (
              <tr key={b.id}>
                <td>{b.code}</td>
                <td>{b.name}</td>
                <td>{b.address || "—"}</td>
                <td>{b.active ? "Active" : "Off"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <form
          className="grid gap-2 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            addBranch.mutate({ code: String(fd.get("code")), name: String(fd.get("name")), address: String(fd.get("address") || "") });
            e.currentTarget.reset();
          }}
        >
          <input name="code" placeholder="Code" required />
          <input name="name" placeholder="Name" required />
          <input name="address" placeholder="Address" />
          <button className="btn-gold">Add branch</button>
        </form>
      </div>

      <BackupCard superAdmin={user?.role === "SUPER_ADMIN"} onDownload={() => downloadBackup()} />
      {canModule(user, "settings") && user?.role === "SUPER_ADMIN" && (
        <div className="card">
          <h2 className="font-semibold">API documentation</h2>
          <p className="mt-1 text-sm text-stone-500">OpenAPI for the REST layer. Use it in Swagger or Postman.</p>
          <Link to="/docs" className="btn-ghost mt-3 inline-flex">Open API docs</Link>
        </div>
      )}
    </>
  );
}

function IntegrationsSettings() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["settings"], queryFn: () => api<any>("/api/settings") });
  const [form, setForm] = useState<any>(null);
  const current = form || data || {};
  const save = useMutation({
    mutationFn: () =>
      api("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({
          assistantEnabled: current.assistantEnabled,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["settings"] });
      setForm(null);
    },
  });

  function set(k: string, v: unknown) {
    setForm({ ...current, [k]: v });
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="font-semibold">MTE assistant</h2>
        <p className="text-sm text-stone-600">Uses live ERP data and built-in MTE workflows only. Answers respect each user&apos;s module access.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={current.assistantEnabled !== false} onChange={(e) => set("assistantEnabled", e.target.checked)} />
          Enable in-app assistant for all users
        </label>
        {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}
        <div className="flex justify-end">
          <button className="btn-gold" disabled={save.isPending} onClick={() => save.mutate()}>Save</button>
        </div>
      </div>
    </div>
  );
}

function BackupCard({ superAdmin, onDownload }: { superAdmin: boolean; onDownload: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState("");
  const restore = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose a backup file first");
      const dump = JSON.parse(await file.text());
      return api<{ restored: number }>("/api/system/restore", { method: "POST", body: JSON.stringify(dump) });
    },
    onSuccess: (res) => setMsg(`Restored ${res.restored} records.`),
  });
  return (
    <div className="card space-y-2">
      <h2 className="font-semibold">Backup & recovery</h2>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={() => onDownload().catch((e) => setMsg((e as Error).message))}>Download backup</button>
        {superAdmin && (
          <>
            <input type="file" accept="application/json" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            <button className="btn-danger" disabled={!file} onClick={() => setAsk(true)}>Restore backup</button>
          </>
        )}
      </div>
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      {restore.error && <p className="text-sm text-red-600">{(restore.error as Error).message}</p>}
      {ask && (
        <ConfirmDialog
          title="Restore this backup?"
          body="Customers, vendors, products, and company settings will be overwritten from the file. Sales orders are not replaced."
          confirmLabel="Restore"
          danger
          busy={restore.isPending}
          onClose={() => setAsk(false)}
          onConfirm={() => { restore.mutate(); setAsk(false); }}
        />
      )}
    </div>
  );
}
