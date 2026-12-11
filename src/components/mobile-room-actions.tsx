"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CleaningStatus, CleaningTaskRole, CleaningWorkflow, RoomStatus } from "@prisma/client";
import { offlineAwareFetch } from "@/lib/offline/queue";
import { useI18n } from "@/lib/i18n/context";
import { canChooseCleanOutcome, canStartCleaning } from "@/lib/mobile-routes";
import { finishLabelForTask, myPartCompleted } from "@/lib/cleaning-style";

export function MobileRoomActions({
  roomId,
  status,
  cleaningStatus,
  cleaningWorkflow = CleaningWorkflow.DIRECT,
  taskRole = null,
  bedsCompletedAt = null,
  restCompletedAt = null,
}: {
  roomId: string;
  status: RoomStatus;
  cleaningStatus: CleaningStatus;
  cleaningWorkflow?: CleaningWorkflow;
  taskRole?: CleaningTaskRole | null;
  bedsCompletedAt?: Date | string | null;
  restCompletedAt?: Date | string | null;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const teamPart =
    taskRole === CleaningTaskRole.BEDS || taskRole === CleaningTaskRole.REST;
  const partDone = myPartCompleted(
    {
      bedsCompletedAt: bedsCompletedAt ? new Date(bedsCompletedAt) : null,
      restCompletedAt: restCompletedAt ? new Date(restCompletedAt) : null,
    },
    taskRole
  );
  const showStart =
    !partDone &&
    canStartCleaning(status, cleaningStatus, { allowWhileCleaning: teamPart });
  const showOutcome =
    !partDone &&
    (canChooseCleanOutcome(status, cleaningStatus) ||
      (teamPart &&
        (status === RoomStatus.CLEANING || cleaningStatus === CleaningStatus.IN_PROGRESS)));
  const inspectWorkflow = cleaningWorkflow === CleaningWorkflow.INSPECT;
  const finishAction = inspectWorkflow && !teamPart ? "ready_to_inspect" : "mark_clean";
  const finishLabel = teamPart
    ? finishLabelForTask(taskRole, inspectWorkflow)
    : inspectWorkflow
      ? t("readyToInspect")
      : t("markClean");
  const finishClass = inspectWorkflow
    ? "rounded-xl bg-amber-500 px-3 py-3 text-sm font-medium text-white disabled:opacity-50"
    : "rounded-xl bg-green-600 px-3 py-3 text-sm font-medium text-white disabled:opacity-50";
  const startLabel =
    taskRole === CleaningTaskRole.BEDS
      ? "Start beds"
      : taskRole === CleaningTaskRole.REST
        ? "Start rest of room"
        : t("startCleaning");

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

  if (partDone) {
    return (
      <p className="text-sm text-muted-foreground">
        Your part is done
        {taskRole === CleaningTaskRole.BEDS
          ? " (beds). Waiting for rest of room."
          : taskRole === CleaningTaskRole.REST
            ? " (rest of room). Waiting for beds."
            : "."}
      </p>
    );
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
            {loading === "start_cleaning" ? "..." : startLabel}
          </button>
          <p className="col-span-2 text-xs text-muted-foreground">
            {teamPart
              ? "Start your part first, then mark it done. The room finishes when both beds and rest are done."
              : inspectWorkflow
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
            {teamPart
              ? "Your part is credited on reports. The room goes clean only after both parts are finished."
              : inspectWorkflow
                ? "Ready to inspect goes to the executive housekeeper. They mark clean to write the PMS."
                : "Mark clean updates HouseKeepAI and writes Clean/Ready to the PMS."}
          </p>
        </>
      )}
    </div>
  );
}
