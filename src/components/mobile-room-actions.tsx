"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CleaningStatus, CleaningWorkflow, RoomStatus } from "@prisma/client";
import { offlineAwareFetch } from "@/lib/offline/queue";
import { useI18n } from "@/lib/i18n/context";
import { canChooseCleanOutcome, canStartCleaning } from "@/lib/mobile-routes";

export function MobileRoomActions({
  roomId,
  status,
  cleaningStatus,
  cleaningWorkflow = CleaningWorkflow.DIRECT,
}: {
  roomId: string;
  status: RoomStatus;
  cleaningStatus: CleaningStatus;
  cleaningWorkflow?: CleaningWorkflow;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showStart = canStartCleaning(status, cleaningStatus);
  const showOutcome = canChooseCleanOutcome(status, cleaningStatus);
  const inspectWorkflow = cleaningWorkflow === CleaningWorkflow.INSPECT;
  const finishAction = inspectWorkflow ? "ready_to_inspect" : "mark_clean";
  const finishLabel = inspectWorkflow ? t("readyToInspect") : t("markClean");
  const finishClass = inspectWorkflow
    ? "rounded-xl bg-amber-500 px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
    : "rounded-xl bg-green-600 px-3 py-3 text-sm font-medium text-white disabled:opacity-50";

  async function act(action: string) {
    setLoading(action);
    setError(null);
    try {
      const res = await offlineAwareFetch(`/api/rooms/${roomId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(
          data.error ||
            (inspectWorkflow
              ? "Please click Start cleaning first, then send for inspection."
              : "Please click Start cleaning first, then mark the room clean.")
        );
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setLoading(null);
    }
  }

  if (!showStart && !showOutcome) return null;

  return (
    <div className="grid grid-cols-2 gap-2">
      {error && <p className="col-span-2 text-sm text-red-600">{error}</p>}
      {showStart && (
        <>
          <button
            type="button"
            onClick={() => act("start_cleaning")}
            disabled={!!loading}
            className="col-span-2 rounded-xl bg-primary px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
          >
            {loading === "start_cleaning" ? "..." : t("startCleaning")}
          </button>
          <p className="col-span-2 text-xs text-muted-foreground">
            {inspectWorkflow
              ? "Click Start cleaning first. Then send ready to inspect — the head housekeeper updates the PMS."
              : "Click Start cleaning first. Mark clean appears after you start and updates the PMS."}
          </p>
        </>
      )}
      {showOutcome && (
        <>
          <button
            type="button"
            onClick={() => act(finishAction)}
            disabled={!!loading}
            className={`col-span-2 ${finishClass}`}
          >
            {loading === finishAction ? "..." : finishLabel}
          </button>
          <p className="col-span-2 text-xs text-muted-foreground">
            {inspectWorkflow
              ? "Ready to inspect goes to the executive housekeeper. They mark clean to write the PMS."
              : "Mark clean updates HouseKeepAI and writes Clean/Ready to the PMS."}
          </p>
        </>
      )}
    </div>
  );
}
