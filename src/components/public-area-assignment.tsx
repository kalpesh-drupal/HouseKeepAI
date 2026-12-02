"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { PublicAreaKind, PublicAreaStatus } from "@prisma/client";
import { cn } from "@/lib/utils";
import { PUBLIC_AREA_KIND_OPTIONS, PUBLIC_AREA_STATUS_CONFIG } from "@/lib/public-areas";
import { type HousekeeperOption } from "@/components/assign-housekeeper-select";

type PublicAreaRow = {
  id: string;
  name: string;
  kind: string;
  status: PublicAreaStatus;
  housekeeperId: string | null;
  housekeeperName: string | null;
  estimatedMinutes: number;
};

const FILTERS = [
  { key: "needs", label: "Needs cleaning" },
  { key: "unassigned", label: "Unassigned" },
  { key: "all", label: "All areas" },
] as const;

function needsCleaning(status: PublicAreaStatus) {
  return status === PublicAreaStatus.DIRTY || status === PublicAreaStatus.CLEANING;
}

export function PublicAreaAssignment({
  areas: initialAreas,
  housekeepers,
}: {
  areas: PublicAreaRow[];
  housekeepers: HousekeeperOption[];
}) {
  const router = useRouter();
  const [areas, setAreas] = useState(initialAreas);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("needs");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingHk, setPendingHk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<PublicAreaKind>(PublicAreaKind.OTHER);
  const [newMinutes, setNewMinutes] = useState("20");

  useEffect(() => {
    setAreas(initialAreas);
  }, [initialAreas]);

  const filtered = useMemo(() => {
    return areas.filter((area) => {
      if (filter === "needs" && !needsCleaning(area.status)) return false;
      if (filter === "unassigned" && area.housekeeperId) return false;
      return true;
    });
  }, [areas, filter]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function applyBulk(housekeeperId: string | null) {
    const areaIds = [...selected];
    if (areaIds.length === 0) {
      setMessage("Select one or more public areas first.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/public-areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ areaIds, housekeeperId }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok || !data.success) {
      setMessage(data.error || "Could not assign public areas");
      return;
    }
    const name = housekeeperId ? housekeepers.find((h) => h.id === housekeeperId)?.name ?? null : null;
    setAreas((prev) =>
      prev.map((area) => (selected.has(area.id) ? { ...area, housekeeperId, housekeeperName: name } : area))
    );
    setSelected(new Set());
    setPendingHk(null);
    setMessage(
      housekeeperId
        ? `Assigned ${data.assigned} public area(s) to ${name ?? "the housekeeper"}.`
        : `Unassigned ${data.assigned} public area(s).`
    );
    router.refresh();
  }

  async function addArea() {
    const name = newName.trim();
    if (!name) {
      setMessage("Enter a name for the public area.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/public-areas", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        kind: newKind,
        estimatedMinutes: Number(newMinutes) || 20,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok || !data.success) {
      setMessage(data.error || "Could not add public area");
      return;
    }
    const created = data.area;
    setAreas((prev) => [
      ...prev,
      {
        id: created.id,
        name: created.name,
        kind: created.kind,
        status: created.status,
        housekeeperId: created.housekeeperId ?? null,
        housekeeperName: created.housekeeper?.name ?? null,
        estimatedMinutes: created.estimatedMinutes,
      },
    ]);
    setNewName("");
    setNewKind(PublicAreaKind.OTHER);
    setNewMinutes("20");
    setFilter("all");
    setMessage(`Added “${created.name}”.`);
    router.refresh();
  }

  async function markDirty(id: string) {
    setBusy(true);
    const res = await fetch(`/api/public-areas/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_dirty" }),
    });
    setBusy(false);
    if (!res.ok) {
      setMessage("Could not mark this area dirty");
      return;
    }
    setAreas((prev) => prev.map((area) => (area.id === id ? { ...area, status: PublicAreaStatus.DIRTY } : area)));
    router.refresh();
  }

  async function removeArea(id: string, name: string) {
    if (!window.confirm(`Remove “${name}” from this hotel’s public areas?`)) return;
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/public-areas/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "remove" }),
    });
    setBusy(false);
    if (!res.ok) {
      setMessage("Could not remove this public area");
      return;
    }
    setAreas((prev) => prev.filter((area) => area.id !== id));
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setMessage(`Removed “${name}”.`);
    router.refresh();
  }

  return (
    <div className="space-y-4 rounded-2xl border border-border bg-card p-6">
      <div>
        <h2 className="font-semibold">Public areas</h2>
        <p className="text-sm text-muted-foreground">
          Add the shared spaces your hotel needs — pool, lobby, hallways, fitness, and more — then assign them like rooms.
          They are not from the PMS.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-border bg-muted/40 p-3">
        <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
          Name
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="e.g. Fitness center"
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-foreground"
            maxLength={80}
          />
        </label>
        <label className="flex min-w-[9rem] flex-col gap-1 text-xs font-medium text-muted-foreground">
          Type
          <select
            value={newKind}
            onChange={(e) => setNewKind(e.target.value as PublicAreaKind)}
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-foreground"
          >
            {PUBLIC_AREA_KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex w-24 flex-col gap-1 text-xs font-medium text-muted-foreground">
          Est. min
          <input
            type="number"
            min={5}
            max={240}
            value={newMinutes}
            onChange={(e) => setNewMinutes(e.target.value)}
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-foreground"
          />
        </label>
        <button
          type="button"
          disabled={busy || !newName.trim()}
          onClick={addArea}
          className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          Add public area
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn(
              "rounded-full px-3 py-1.5 text-sm font-medium",
              filter === f.key ? "bg-primary text-white" : "bg-muted text-muted-foreground hover:bg-accent"
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted p-3">
        <span className="text-sm text-muted-foreground">{selected.size} selected</span>
        <select
          value={pendingHk ?? ""}
          onChange={(e) => setPendingHk(e.target.value || null)}
          className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
        >
          <option value="">Choose housekeeper</option>
          {housekeepers.map((hk) => (
            <option key={hk.id} value={hk.id}>
              {hk.label || hk.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || selected.size === 0 || !pendingHk}
          onClick={() => applyBulk(pendingHk)}
          className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          Assign selected
        </button>
        <button
          type="button"
          disabled={busy || selected.size === 0}
          onClick={() => applyBulk(null)}
          className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
        >
          Unassign selected
        </button>
      </div>

      {message && <p className="text-sm text-muted-foreground">{message}</p>}

      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2">
                <input
                  type="checkbox"
                  checked={filtered.length > 0 && filtered.every((a) => selected.has(a.id))}
                  onChange={() => {
                    const ids = filtered.map((a) => a.id);
                    const allOn = ids.length > 0 && ids.every((id) => selected.has(id));
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (allOn) ids.forEach((id) => next.delete(id));
                      else ids.forEach((id) => next.add(id));
                      return next;
                    });
                  }}
                  aria-label="Select visible public areas"
                />
              </th>
              <th className="px-3 py-2">Area</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Housekeeper</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filtered.map((area) => {
              const config = PUBLIC_AREA_STATUS_CONFIG[area.status];
              return (
                <tr key={area.id} className="hover:bg-muted/50">
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      checked={selected.has(area.id)}
                      onChange={() => toggle(area.id)}
                      aria-label={`Select ${area.name}`}
                    />
                  </td>
                  <td className="px-3 py-2 font-semibold">
                    {area.name}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      Est. {area.estimatedMinutes} min
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", config.className)}>
                      {config.label}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{area.housekeeperName || "Unassigned"}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      {area.status === PublicAreaStatus.CLEAN && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => markDirty(area.id)}
                          className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
                        >
                          Mark dirty
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => removeArea(area.id, area.name)}
                        className="rounded-lg border border-border px-2 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                  No public areas match this filter. Add one above for your hotel.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
