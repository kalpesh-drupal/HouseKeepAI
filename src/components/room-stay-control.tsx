"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { GuestStayStatus } from "@prisma/client";
import { offlineAwareFetch } from "@/lib/offline/queue";

const STAY_BUTTONS = [
  { stay: GuestStayStatus.CHECKED_OUT, label: "Checked out" },
  { stay: GuestStayStatus.DEPARTING, label: "Departing" },
  { stay: GuestStayStatus.STAYOVER, label: "Stayover" },
] as const;

export function RoomStayControl({
  roomId,
  guestStatus,
}: {
  roomId: string;
  guestStatus: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function setStay(stay: string) {
    setLoading(stay);
    setError(null);
    setNote(null);
    try {
      const res = await offlineAwareFetch(`/api/rooms/${roomId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_guest_stay", stay }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not update the stay");
        return;
      }
      if (data.markedDirty) {
        setNote("Guest checked out. Room marked dirty for a checkout clean.");
      }
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-6">
      <h2 className="mb-1 font-semibold">Guest stay</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Use this after the morning report when a guest checks out early or extends the stay.
      </p>
      <div className="flex flex-wrap gap-2">
        {STAY_BUTTONS.map((button) => {
          const active = guestStatus === button.stay;
          return (
            <button
              key={button.stay}
              type="button"
              onClick={() => void setStay(button.stay)}
              disabled={loading !== null || active}
              className={
                active
                  ? "rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white"
                  : "rounded-xl border border-border bg-white px-4 py-2 text-sm font-medium hover:border-primary disabled:opacity-50"
              }
            >
              {loading === button.stay ? "..." : button.label}
            </button>
          );
        })}
      </div>
      {note && <p className="mt-3 text-sm text-muted-foreground">{note}</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}
