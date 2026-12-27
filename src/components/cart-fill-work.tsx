"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CleaningTimer } from "@/components/cleaning-timer";
import { offlineAwareFetch } from "@/lib/offline/queue";
import { useI18n } from "@/lib/i18n/context";
import { formatDuration } from "@/lib/business-day";

export function CartFillWork({
  startedAt,
  finishedCount,
  lastDurationSeconds,
}: {
  startedAt: Date | string | null;
  finishedCount: number;
  lastDurationSeconds: number | null;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = !!startedAt;

  async function act(action: "start" | "finish") {
    setLoading(action);
    setError(null);
    try {
      const res = await offlineAwareFetch("/api/cart-fill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not update cart fill");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <h3 className="text-lg font-bold">{t("cartFill")}</h3>
        <CleaningTimer startedAt={startedAt} active={active} />
      </div>
      <p className="mb-3 text-sm text-muted-foreground">{t("cartFillHint")}</p>
      {finishedCount > 0 && lastDurationSeconds != null && !active && (
        <p className="mb-3 text-xs text-muted-foreground">
          {t("cartFillDone").replace("{time}", formatDuration(lastDurationSeconds))}
        </p>
      )}
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      {!active ? (
        <button
          type="button"
          disabled={!!loading}
          onClick={() => void act("start")}
          className="w-full rounded-xl bg-primary px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading === "start" ? "..." : t("startCartFill")}
        </button>
      ) : (
        <button
          type="button"
          disabled={!!loading}
          onClick={() => void act("finish")}
          className="w-full rounded-xl bg-green-600 px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading === "finish" ? "..." : t("finishCartFill")}
        </button>
      )}
    </div>
  );
}
