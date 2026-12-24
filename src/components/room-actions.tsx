"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CleaningStatus, CleaningTaskRole, CleaningWorkflow, RoomStatus, UserRole } from "@prisma/client";
import { Loader2 } from "lucide-react";
import { offlineAwareFetch } from "@/lib/offline/queue";
import { canChooseCleanOutcome, canStartCleaning } from "@/lib/mobile-routes";
import { canInspectRooms, canSetRoomHkStatus } from "@/lib/utils";
import { finishLabelForTask, isTeamPartRole, myPartCompleted, startLabelForTask, waitingOnTeamLabel } from "@/lib/cleaning-style";

interface RoomActionsProps {
  roomId: string;
  status: RoomStatus;
  cleaningStatus: CleaningStatus;
  userRole: UserRole;
  cleaningWorkflow?: CleaningWorkflow;
  taskRole?: CleaningTaskRole | null;
  bedsCompletedAt?: Date | string | null;
  restCompletedAt?: Date | string | null;
  bathCompletedAt?: Date | string | null;
  bedHousekeeperId?: string | null;
  restHousekeeperId?: string | null;
  bathHousekeeperId?: string | null;
  isVip?: boolean;
  isRush?: boolean;
}

const MANAGER_ROLES: UserRole[] = [
  UserRole.FRONT_DESK,
  UserRole.GENERAL_MANAGER,
  UserRole.OWNER,
  UserRole.EXECUTIVE_HOUSEKEEPER,
  UserRole.HEAD_HOUSEKEEPER,
  UserRole.HOUSEKEEPING_MANAGER,
];

export function RoomActions({
  roomId,
  status,
  cleaningStatus,
  userRole,
  cleaningWorkflow = CleaningWorkflow.DIRECT,
  taskRole = null,
  bedsCompletedAt = null,
  restCompletedAt = null,
  bathCompletedAt = null,
  bedHousekeeperId = null,
  restHousekeeperId = null,
  bathHousekeeperId = null,
  isVip,
  isRush,
}: RoomActionsProps) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canManage = MANAGER_ROLES.includes(userRole);
  const deskCanSet = canSetRoomHkStatus(userRole);
  const isHousekeeper = userRole === UserRole.HOUSEKEEPER;
  const inspectWorkflow = cleaningWorkflow === CleaningWorkflow.INSPECT;
  const teamPart = isTeamPartRole(taskRole);
  const partDone = myPartCompleted(
    {
      bedsCompletedAt: bedsCompletedAt ? new Date(bedsCompletedAt) : null,
      restCompletedAt: restCompletedAt ? new Date(restCompletedAt) : null,
      bathCompletedAt: bathCompletedAt ? new Date(bathCompletedAt) : null,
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
  const awaitingInspection =
    status === RoomStatus.READY_TO_INSPECT || cleaningStatus === CleaningStatus.NEEDS_INSPECTION;
  const finishLabel = finishLabelForTask(taskRole, inspectWorkflow);

  async function performAction(action: string) {
    setLoading(action);
    setError(null);
    try {
      const res = await offlineAwareFetch(`/api/rooms/${roomId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : "Please click Start cleaning first, then mark the room clean."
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

  const buttons: { action: string; label: string; show: boolean }[] = [
    {
      action: "start_cleaning",
      label: teamPart ? startLabelForTask(taskRole) : "Start Cleaning",
      show: showStart,
    },
    {
      action: "mark_clean",
      label: teamPart ? finishLabel : "Mark clean",
      show:
        (showOutcome && (!isHousekeeper || !inspectWorkflow || teamPart)) ||
        (awaitingInspection && canInspectRooms(userRole)) ||
        (deskCanSet && status !== RoomStatus.OUT_OF_INVENTORY),
    },
    {
      action: "mark_dirty",
      label: "Mark dirty",
      show: deskCanSet && status !== RoomStatus.VACANT_DIRTY && status !== RoomStatus.OUT_OF_INVENTORY,
    },
    {
      action: "ready_to_inspect",
      label: "Ready to inspect",
      show: !teamPart && showOutcome && (!isHousekeeper || inspectWorkflow),
    },
    {
      action: "send_back",
      label: "Send back dirty",
      show: awaitingInspection && canInspectRooms(userRole),
    },
    { action: "report_issue", label: "Report Issue", show: true },
    { action: "block_ooo", label: "Out of Order", show: canManage && status !== RoomStatus.OUT_OF_ORDER },
    { action: "mark_rush", label: "Rush Clean", show: canManage && !isRush },
    { action: "clear_rush", label: "Clear Rush", show: canManage && !!isRush },
    { action: "mark_vip", label: isVip ? "Clear VIP" : "Mark VIP", show: canManage },
  ];

  return (
    <div className="rounded-2xl border border-border bg-card p-6">
      <h2 className="mb-4 font-semibold">Actions</h2>
      {partDone && (
        <p className="mb-3 text-sm text-muted-foreground">
          Your part is done. {waitingOnTeamLabel(
            {
              bedHousekeeperId,
              restHousekeeperId,
              bathHousekeeperId,
              bedsCompletedAt,
              restCompletedAt,
              bathCompletedAt,
            },
            taskRole
          )}
        </p>
      )}
      {showStart && !deskCanSet && !partDone && (
        <p className="mb-3 text-sm text-muted-foreground">
          Click <span className="font-medium text-foreground">Start</span> first
          {teamPart
            ? ", then mark your part done."
            : isHousekeeper && inspectWorkflow
              ? ", then send the room for inspection."
              : ", then mark the room clean."}
        </p>
      )}
      {isHousekeeper && inspectWorkflow && showOutcome && !teamPart && (
        <p className="mb-3 text-sm text-muted-foreground">
          This property requires inspection. Send ready to inspect — the executive housekeeper marks clean to the PMS.
        </p>
      )}
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        {buttons
          .filter((b) => b.show)
          .map((btn) => (
            <button
              key={btn.action}
              onClick={() => performAction(btn.action)}
              disabled={loading !== null}
              className="flex items-center gap-2 rounded-xl border border-border bg-white px-4 py-2 text-sm font-medium transition hover:border-primary hover:bg-accent disabled:opacity-50"
            >
              {loading === btn.action && <Loader2 className="h-4 w-4 animate-spin" />}
              {btn.label}
            </button>
          ))}
      </div>
    </div>
  );
}
