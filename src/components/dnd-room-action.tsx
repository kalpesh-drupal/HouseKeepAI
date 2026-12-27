"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { offlineAwareFetch } from "@/lib/offline/queue";
import { useI18n } from "@/lib/i18n/context";
import { canMarkDoNotDisturb } from "@/lib/stay";

export function DndRoomAction({
  roomId,
  guestStatus,
  doNotDisturb,
}: {
  roomId: string;
  guestStatus: string | null | undefined;
  doNotDisturb?: boolean;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dnd = !!doNotDisturb;
  const canMark = canMarkDoNotDisturb(guestStatus) || dnd;

  if (!canMark) return null;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const res = await offlineAwareFetch(`/api/rooms/${roomId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_dnd" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? data.error : "Could not update DND");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {dnd && (
        <p className="rounded-xl bg-zinc-800 px-3 py-2 text-sm font-medium text-white">
          {t("dndOnDoor")}
        </p>
      )}
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        className={
          dnd
            ? "w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-sm font-medium text-zinc-900 disabled:opacity-50"
            : "w-full rounded-xl bg-zinc-800 px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
        }
      >
        {busy ? "..." : dnd ? t("clearDnd") : t("markDnd")}
      </button>
      <p className="text-xs text-muted-foreground">{dnd ? t("dndSkipClean") : t("dndHint")}</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
