"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PublicAreaStatus } from "@prisma/client";
import { CleaningTimer } from "@/components/cleaning-timer";
import { PUBLIC_AREA_STATUS_CONFIG } from "@/lib/public-areas";

export function PublicAreaWork({
  areas,
}: {
  areas: Array<{
    id: string;
    name: string;
    status: PublicAreaStatus;
    estimatedMinutes: number;
    cleaningStartedAt: Date | string | null;
  }>;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(id: string, action: string) {
    setLoading(`${id}:${action}`);
    setError(null);
    try {
      const res = await fetch(`/api/public-areas/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not update this public area");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setLoading(null);
    }
  }

  if (areas.length === 0) return null;

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-xl font-semibold">Your public areas</h2>
        <p className="text-sm text-muted-foreground">Shared spaces assigned to you for today.</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {areas.map((area) => {
        const config = PUBLIC_AREA_STATUS_CONFIG[area.status];
        const starting = loading === `${area.id}:start_cleaning`;
        const finishing = loading === `${area.id}:mark_clean`;
        return (
          <div key={area.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <h3 className="text-lg font-bold">{area.name}</h3>
                <CleaningTimer
                  startedAt={area.cleaningStartedAt}
                  active={area.status === PublicAreaStatus.CLEANING}
                />
              </div>
              <span className={`rounded-full px-2 py-1 text-xs font-medium ${config.className}`}>
                {config.label}
              </span>
            </div>
            <p className="mb-3 text-xs text-muted-foreground">Est. {area.estimatedMinutes} min</p>
            <div className="grid grid-cols-2 gap-2">
              {(area.status === PublicAreaStatus.DIRTY || area.status === PublicAreaStatus.CLEAN) && (
                <button
                  type="button"
                  disabled={!!loading}
                  onClick={() => act(area.id, "start_cleaning")}
                  className="col-span-2 rounded-xl bg-primary px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
                >
                  {starting ? "..." : "Start cleaning"}
                </button>
              )}
              {area.status === PublicAreaStatus.CLEANING && (
                <button
                  type="button"
                  disabled={!!loading}
                  onClick={() => act(area.id, "mark_clean")}
                  className="col-span-2 rounded-xl bg-green-600 px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
                >
                  {finishing ? "..." : "Mark clean"}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
