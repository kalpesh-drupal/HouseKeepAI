"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { UserRole } from "@prisma/client";
import { ROLE_LABELS } from "@/lib/utils";
import { staffExportRows, staffTemplateCsv } from "@/lib/staff-spreadsheet";

type StaffUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
};

export function UsersAdminPanel({
  users: initial,
  resetRequests = [],
}: {
  users: StaffUser[];
  resetRequests?: StaffUser[];
}) {
  const router = useRouter();
  const importFileRef = useRef<HTMLInputElement>(null);
  const [users, setUsers] = useState(initial);
  const [form, setForm] = useState({ name: "", email: "", role: "HOUSEKEEPER" as UserRole, password: "password123" });
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    const res = await fetch("/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const data = await res.json();
    setLoading(false);
    if (!data.success) {
      setMessage(data.error || "Failed");
      return;
    }
    setUsers((prev) => [...prev, data.user].sort((a, b) => a.name.localeCompare(b.name)));
    setForm({ name: "", email: "", role: "HOUSEKEEPER", password: "password123" });
    setMessage("User created");
    router.refresh();
  }

  async function resetPassword(user: StaffUser) {
    const password = window.prompt(`New password for ${user.name} (${user.email})\nMinimum 8 characters.`, "");
    if (password == null) return;
    if (password.length < 8) {
      setMessage("Password must be at least 8 characters");
      return;
    }
    const res = await fetch(`/api/users/${user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    setMessage(data.success ? `Password updated for ${user.email}. Tell them the new password.` : data.error || "Could not reset password");
    if (data.success) router.refresh();
  }

  function download(content: string, name: string, type: string) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    const rows = staffExportRows(users);
    if (!rows.length) {
      setMessage("There is no staff to export.");
      return;
    }
    const headers = Object.keys(rows[0]);
    const csv = [
      headers.join(","),
      ...rows.map((row) => headers.map((header) => `"${String(row[header as keyof typeof row]).replace(/"/g, '""')}"`).join(",")),
    ].join("\n");
    download(csv, "housekeepai-staff-list.csv", "text/csv");
  }

  function exportExcel() {
    const rows = staffExportRows(users);
    if (!rows.length) {
      setMessage("There is no staff to export.");
      return;
    }
    const headers = Object.keys(rows[0]);
    const tsv = [
      headers.join("\t"),
      ...rows.map((row) => headers.map((header) => String(row[header as keyof typeof row])).join("\t")),
    ].join("\n");
    download(tsv, "housekeepai-staff-list.xls", "application/vnd.ms-excel");
  }

  function downloadTemplate() {
    download(staffTemplateCsv(), "housekeepai-staff-import-template.csv", "text/csv");
  }

  async function importStaff(file: File) {
    setImporting(true);
    setMessage(null);
    setImportErrors([]);
    const body = new FormData();
    body.append("file", file);
    const res = await fetch("/api/users/import", { method: "POST", body });
    const data = await res.json();
    setImporting(false);
    if (!res.ok && !data.created && !data.updated) {
      setMessage(data.error || "Could not import that staff list.");
      return;
    }
    if (Array.isArray(data.users)) {
      setUsers(data.users);
    }
    const parts = [
      data.created ? `${data.created} created` : null,
      data.updated ? `${data.updated} updated` : null,
      data.errors?.length ? `${data.errors.length} skipped` : null,
    ].filter(Boolean);
    setMessage(parts.length ? `Staff import: ${parts.join(", ")}.` : data.error || "No staff were imported.");
    setImportErrors(
      (data.errors || []).map((item: { row: number; message: string }) => `Row ${item.row}: ${item.message}`),
    );
    router.refresh();
  }

  async function updateUser(id: string, patch: Record<string, unknown>) {
    const res = await fetch(`/api/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (data.success) {
      setUsers((prev) => prev.map((u) => (u.id === id ? data.user : u)));
      router.refresh();
    }
  }

  return (
    <div className="space-y-6">
      {resetRequests.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">Password reset requests</p>
          <ul className="mt-2 space-y-2">
            {resetRequests.map((user) => (
              <li key={user.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {user.name} · {user.email}
                </span>
                <button
                  type="button"
                  onClick={() => resetPassword(user)}
                  className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-white"
                >
                  Set new password
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={exportCsv} className="rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-muted">
          Export CSV
        </button>
        <button type="button" onClick={exportExcel} className="rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-muted">
          Export Excel
        </button>
        <button type="button" onClick={downloadTemplate} className="rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-muted">
          Download template
        </button>
        <input
          ref={importFileRef}
          type="file"
          accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void importStaff(file);
          }}
        />
        <button
          type="button"
          disabled={importing}
          onClick={() => importFileRef.current?.click()}
          className="rounded-xl bg-primary px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {importing ? "Importing..." : "Import staff list"}
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        Export downloads name, email, role, and status. Import creates new logins and updates matching emails at this hotel. Leave Password blank to keep the current password, or to use password123 for a new login.
      </p>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {importErrors.length > 0 && (
        <ul className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          {importErrors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}

      <form onSubmit={createUser} className="grid gap-3 rounded-2xl border border-border bg-card p-6 md:grid-cols-2">
        <h2 className="md:col-span-2 font-semibold">Add staff user</h2>
        <input
          required
          placeholder="Full name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          className="rounded-xl border border-border px-3 py-2 text-sm"
        />
        <input
          required
          type="email"
          placeholder="Email"
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
          className="rounded-xl border border-border px-3 py-2 text-sm"
        />
        <select
          value={form.role}
          onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
          className="rounded-xl border border-border px-3 py-2 text-sm"
        >
          {Object.values(UserRole).map((r) => (
            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
          ))}
        </select>
        <input
          type="password"
          placeholder="Temp password"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          className="rounded-xl border border-border px-3 py-2 text-sm"
        />
        <button type="submit" disabled={loading} className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white md:col-span-2">
          {loading ? "Creating..." : "Create user"}
        </button>
      </form>

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.map((u) => (
              <tr key={u.id} className={!u.active ? "opacity-50" : ""}>
                <td className="px-4 py-3 font-medium">{u.name}</td>
                <td className="px-4 py-3">{u.email}</td>
                <td className="px-4 py-3">
                  <select
                    value={u.role}
                    onChange={(e) => updateUser(u.id, { role: e.target.value })}
                    className="rounded-lg border border-border px-2 py-1 text-xs"
                  >
                    {Object.values(UserRole).map((r) => (
                      <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-3">{u.active ? "Active" : "Inactive"}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => updateUser(u.id, { active: !u.active })}
                      className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      {u.active ? "Deactivate" : "Activate"}
                    </button>
                    <button
                      onClick={() => resetPassword(u)}
                      className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      Reset password
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
