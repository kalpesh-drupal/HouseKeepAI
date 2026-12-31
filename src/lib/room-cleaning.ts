import {
  CleaningStatus,
  CleaningStyle,
  CleaningTaskRole,
  GuestStayStatus,
  RoomStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { INSPECTION_CHECKLIST_ITEMS } from "@/lib/utils";
import { resetRoomChecklist } from "@/lib/room-inventory";
import { closeOpenRoomSessions, finishCleaningSession, recordTeamTotalSession } from "@/lib/cleaning-log";
import { enqueuePortalMarkCleanWhenReady } from "@/lib/pms/clean-hold";
import { isTeamAssigned, teamPartsComplete } from "@/lib/cleaning-style";
import { loadAssignmentRooms, recordRoomAssignments } from "@/lib/room-assignment-log";

export type RoomWork = {
  id: string;
  hotelId: string;
  number: string;
  status: RoomStatus;
  cleaningStatus: CleaningStatus;
  guestStatus: GuestStayStatus;
  housekeeperId: string | null;
  bedHousekeeperId?: string | null;
  restHousekeeperId?: string | null;
  bathHousekeeperId?: string | null;
  bedsCompletedAt?: Date | null;
  restCompletedAt?: Date | null;
  bathCompletedAt?: Date | null;
  bedsDurationSeconds?: number | null;
  restDurationSeconds?: number | null;
  bathDurationSeconds?: number | null;
  totalCleanDurationSeconds?: number | null;
  inspectorId: string | null;
  cleaningStartedAt: Date | null;
};

function finishedCleaning(room: RoomWork) {
  return (
    room.status === RoomStatus.CLEANING ||
    room.status === RoomStatus.VACANT_DIRTY ||
    room.cleaningStatus === CleaningStatus.IN_PROGRESS ||
    room.cleaningStatus === CleaningStatus.NOT_STARTED ||
    room.cleaningStatus === CleaningStatus.INSPECTION_FAILED
  );
}

export function isAwaitingInspection(room: { status: RoomStatus; cleaningStatus: CleaningStatus }) {
  return room.status === RoomStatus.READY_TO_INSPECT || room.cleaningStatus === CleaningStatus.NEEDS_INSPECTION;
}

async function consumeSupplies(hotelId: string) {
  const items = await prisma.inventoryItem.findMany({
    where: { hotelId, usagePerClean: { gt: 0 } },
  });
  for (const item of items) {
    await prisma.inventoryItem.update({
      where: { id: item.id },
      data: { quantity: Math.max(0, item.quantity - item.usagePerClean) },
    });
  }
}

async function closePendingInspections(roomId: string, status: "APPROVED" | "REJECTED") {
  await prisma.inspection.updateMany({
    where: { roomId, status: "PENDING" },
    data: status === "APPROVED" ? { status, score: 100 } : { status },
  });
}

async function inspectorFor(room: RoomWork, actorId: string) {
  if (room.inspectorId) return room.inspectorId;
  const head = await prisma.user.findFirst({
    where: {
      hotelId: room.hotelId,
      role: { in: [UserRole.EXECUTIVE_HOUSEKEEPER, UserRole.HEAD_HOUSEKEEPER, UserRole.HOUSEKEEPING_MANAGER] },
      active: true,
    },
    select: { id: true },
  });
  return head?.id ?? actorId;
}

function claimHousekeeper(room: RoomWork, actorId: string, actorIsStaff: boolean) {
  if (!actorIsStaff) return room.housekeeperId;
  if (!room.housekeeperId || room.housekeeperId === actorId) return actorId;
  return room.housekeeperId;
}

async function logClaimedAssignment(room: RoomWork, nextHousekeeperId: string | null) {
  if ((room.housekeeperId ?? null) === (nextHousekeeperId ?? null)) return;
  const [assignmentRoom] = await loadAssignmentRooms(room.hotelId, [room.id]);
  if (!assignmentRoom) return;
  const nextHousekeeper = nextHousekeeperId
    ? await prisma.user.findUnique({
        where: { id: nextHousekeeperId },
        select: { name: true },
      })
    : null;
  await recordRoomAssignments({
    hotelId: room.hotelId,
    rooms: [assignmentRoom],
    next: {
      housekeeperId: nextHousekeeperId,
      housekeeperName: nextHousekeeper?.name ?? null,
    },
  });
}

async function finalizeRoomClean(room: RoomWork, actorId: string, actorIsStaff: boolean) {
  const claimingFinish = actorIsStaff && !isAwaitingInspection(room);
  // Inspection approval happens after the clean. Do not add the wait to an open timer.
  if (!isAwaitingInspection(room)) {
    await closeOpenRoomSessions({ roomId: room.id, outcome: "CLEAN" });
  }
  await closePendingInspections(room.id, "APPROVED");
  if (claimingFinish) {
    await logClaimedAssignment(room, claimHousekeeper(room, actorId, actorIsStaff));
  }
  await prisma.room.update({
    where: { id: room.id },
    data: {
      status: RoomStatus.VACANT_CLEAN,
      cleaningStatus: CleaningStatus.COMPLETED,
      manualLock: true,
      cleaningStartedAt: null,
      bedsCompletedAt: null,
      restCompletedAt: null,
      bathCompletedAt: null,
      housekeeperId: claimingFinish ? claimHousekeeper(room, actorId, actorIsStaff) : room.housekeeperId,
    },
  });
  await enqueuePortalMarkCleanWhenReady({
    hotelId: room.hotelId,
    roomId: room.id,
    roomNumber: room.number,
    guestStatus: room.guestStatus,
  });
}

async function finalizeRoomReadyToInspect(room: RoomWork, actorId: string, actorIsStaff: boolean) {
  await closeOpenRoomSessions({ roomId: room.id, outcome: "READY_TO_INSPECT" });
  const inspectorId = await inspectorFor(room, actorId);
  const pending = await prisma.inspection.findFirst({
    where: { roomId: room.id, status: "PENDING" },
    select: { id: true },
  });
  if (!pending) {
    await prisma.inspection.create({
      data: {
        roomId: room.id,
        inspectorId,
        status: "PENDING",
        items: {
          create: INSPECTION_CHECKLIST_ITEMS.map((label, i) => ({ label, sortOrder: i })),
        },
      },
    });
  }
  await logClaimedAssignment(room, claimHousekeeper(room, actorId, actorIsStaff));
  await prisma.room.update({
    where: { id: room.id },
    data: {
      status: RoomStatus.READY_TO_INSPECT,
      cleaningStatus: CleaningStatus.NEEDS_INSPECTION,
      manualLock: true,
      cleaningStartedAt: null,
      bedsCompletedAt: null,
      restCompletedAt: null,
      bathCompletedAt: null,
      inspectorId,
      housekeeperId: claimHousekeeper(room, actorId, actorIsStaff),
    },
  });
}

export async function markRoomClean(room: RoomWork, actorId: string, actorIsStaff: boolean) {
  const claimingFinish = actorIsStaff && !isAwaitingInspection(room);
  if (claimingFinish) {
    await consumeSupplies(room.hotelId);
  }
  // Inspection approval only changes the room. The clean was already timed when
  // the housekeeper or team sent it to inspection.
  if (!isAwaitingInspection(room)) {
    await finishCleaningSession({
      hotelId: room.hotelId,
      roomId: room.id,
      roomNumber: room.number,
      housekeeperId: claimHousekeeper(room, actorId, actorIsStaff),
      cleaningStartedAt: room.cleaningStartedAt,
      outcome: "CLEAN",
      taskRole: CleaningTaskRole.SOLO,
    });
  }
  await finalizeRoomClean(room, actorId, actorIsStaff);
}

/** Finish a room after its cleaning session was already closed with a typical duration. */
export async function finalizeForgottenRoom(
  room: RoomWork,
  outcome: "CLEAN" | "READY_TO_INSPECT"
) {
  const actorId = room.housekeeperId ?? room.id;
  const actorIsStaff = Boolean(room.housekeeperId);
  if (outcome === "READY_TO_INSPECT") {
    await finalizeRoomReadyToInspect(room, actorId, actorIsStaff);
    return;
  }
  await finalizeRoomClean(room, actorId, actorIsStaff);
}

export async function markRoomReadyToInspect(room: RoomWork, actorId: string, actorIsStaff: boolean) {
  if (finishedCleaning(room)) {
    await consumeSupplies(room.hotelId);
  }
  await finishCleaningSession({
    hotelId: room.hotelId,
    roomId: room.id,
    roomNumber: room.number,
    housekeeperId: claimHousekeeper(room, actorId, actorIsStaff),
    cleaningStartedAt: room.cleaningStartedAt,
    outcome: "READY_TO_INSPECT",
    taskRole: CleaningTaskRole.SOLO,
  });
  await finalizeRoomReadyToInspect(room, actorId, actorIsStaff);
}

function durationFieldFor(taskRole: CleaningTaskRole) {
  if (taskRole === CleaningTaskRole.BEDS) return "bedsDurationSeconds" as const;
  if (taskRole === CleaningTaskRole.REST) return "restDurationSeconds" as const;
  if (taskRole === CleaningTaskRole.BATH) return "bathDurationSeconds" as const;
  return null;
}

/**
 * Team mode: finish beds, bathroom, or rest for this actor.
 * Each part keeps its own time. When every assigned part is done,
 * store the room total as the sum of those times.
 */
export async function completeTeamTask(input: {
  room: RoomWork;
  actorId: string;
  taskRole: CleaningTaskRole;
  finalOutcome: "CLEAN" | "READY_TO_INSPECT";
}): Promise<{ roomComplete: boolean }> {
  const { room, actorId, taskRole, finalOutcome } = input;
  const now = new Date();

  const nextBeds =
    taskRole === CleaningTaskRole.BEDS || taskRole === CleaningTaskRole.SOLO
      ? now
      : room.bedsCompletedAt ?? null;
  const nextRest =
    taskRole === CleaningTaskRole.REST || taskRole === CleaningTaskRole.SOLO
      ? now
      : room.restCompletedAt ?? null;
  const nextBath =
    taskRole === CleaningTaskRole.BATH || taskRole === CleaningTaskRole.SOLO
      ? now
      : room.bathCompletedAt ?? null;

  const allDone =
    taskRole === CleaningTaskRole.SOLO ||
    teamPartsComplete({
      bedsCompletedAt: nextBeds,
      restCompletedAt: nextRest,
      bathCompletedAt: nextBath,
      bedHousekeeperId: room.bedHousekeeperId ?? null,
      restHousekeeperId: room.restHousekeeperId ?? null,
      bathHousekeeperId: room.bathHousekeeperId ?? null,
    });

  // Credit this person's task as finished. Room outcome applies only when every part is done.
  const durationSeconds = await finishCleaningSession({
    hotelId: room.hotelId,
    roomId: room.id,
    roomNumber: room.number,
    housekeeperId: actorId,
    cleaningStartedAt: room.cleaningStartedAt,
    outcome: allDone ? finalOutcome : "CLEAN",
    taskRole,
  });

  const durationField = durationFieldFor(taskRole);
  const nextBedsDuration =
    taskRole === CleaningTaskRole.BEDS || taskRole === CleaningTaskRole.SOLO
      ? durationSeconds
      : room.bedsDurationSeconds ?? null;
  const nextRestDuration =
    taskRole === CleaningTaskRole.REST || taskRole === CleaningTaskRole.SOLO
      ? durationSeconds
      : room.restDurationSeconds ?? null;
  const nextBathDuration =
    taskRole === CleaningTaskRole.BATH
      ? durationSeconds
      : room.bathDurationSeconds ?? null;
  const totalDuration =
    (room.bedHousekeeperId || taskRole === CleaningTaskRole.BEDS || taskRole === CleaningTaskRole.SOLO
      ? nextBedsDuration ?? 0
      : 0) +
    (room.restHousekeeperId || taskRole === CleaningTaskRole.REST || taskRole === CleaningTaskRole.SOLO
      ? nextRestDuration ?? 0
      : 0) +
    (room.bathHousekeeperId || taskRole === CleaningTaskRole.BATH ? nextBathDuration ?? 0 : 0);

  const updated = {
    ...room,
    bedsCompletedAt: nextBeds,
    restCompletedAt: nextRest,
    bathCompletedAt: nextBath,
    bedsDurationSeconds: nextBedsDuration,
    restDurationSeconds: nextRestDuration,
    bathDurationSeconds: nextBathDuration,
    totalCleanDurationSeconds: allDone ? totalDuration : room.totalCleanDurationSeconds ?? null,
  };

  if (!allDone) {
    await prisma.room.update({
      where: { id: room.id },
      data: {
        status: RoomStatus.CLEANING,
        cleaningStatus: CleaningStatus.IN_PROGRESS,
        manualLock: true,
        bedsCompletedAt: nextBeds,
        restCompletedAt: nextRest,
        bathCompletedAt: nextBath,
        ...(durationField ? { [durationField]: durationSeconds } : {}),
      },
    });
    return { roomComplete: false };
  }

  await prisma.room.update({
    where: { id: room.id },
    data: {
      bedsCompletedAt: nextBeds,
      restCompletedAt: nextRest,
      bathCompletedAt: nextBath,
      ...(durationField ? { [durationField]: durationSeconds } : {}),
      totalCleanDurationSeconds: totalDuration,
    },
  });
  await recordTeamTotalSession({
    hotelId: room.hotelId,
    roomId: room.id,
    roomNumber: room.number,
    durationSeconds: totalDuration,
    outcome: finalOutcome,
  });

  if (finishedCleaning(room) || room.status === RoomStatus.CLEANING) {
    await consumeSupplies(room.hotelId);
  }

  if (finalOutcome === "READY_TO_INSPECT") {
    await finalizeRoomReadyToInspect(updated, actorId, true);
  } else {
    await finalizeRoomClean(updated, actorId, true);
  }
  return { roomComplete: true };
}

export function roomUsesTeamFlow(
  style: CleaningStyle,
  room: { bedHousekeeperId?: string | null; restHousekeeperId?: string | null; bathHousekeeperId?: string | null }
) {
  return style === CleaningStyle.TEAM && isTeamAssigned({
    bedHousekeeperId: room.bedHousekeeperId ?? null,
    restHousekeeperId: room.restHousekeeperId ?? null,
    bathHousekeeperId: room.bathHousekeeperId ?? null,
  });
}

export async function sendRoomBackDirty(room: RoomWork) {
  await closePendingInspections(room.id, "REJECTED");
  await prisma.room.update({
    where: { id: room.id },
    data: {
      status: RoomStatus.VACANT_DIRTY,
      cleaningStatus: CleaningStatus.INSPECTION_FAILED,
      manualLock: true,
      cleaningStartedAt: null,
      bedsCompletedAt: null,
      restCompletedAt: null,
      bathCompletedAt: null,
      bedsDurationSeconds: null,
      restDurationSeconds: null,
      bathDurationSeconds: null,
      totalCleanDurationSeconds: null,
      pmsCleanDeferred: false,
      lastAppCleanAt: null,
    },
  });
  await resetRoomChecklist(room.id);
}

/** Front desk / managers: set room dirty for housekeeping (HouseKeepAI only — no SkyTouch write). */
export async function markRoomDirty(room: RoomWork) {
  await closePendingInspections(room.id, "REJECTED");
  await prisma.room.update({
    where: { id: room.id },
    data: {
      status: RoomStatus.VACANT_DIRTY,
      cleaningStatus: CleaningStatus.NOT_STARTED,
      manualLock: true,
      cleaningStartedAt: null,
      bedsCompletedAt: null,
      restCompletedAt: null,
      bathCompletedAt: null,
      bedsDurationSeconds: null,
      restDurationSeconds: null,
      bathDurationSeconds: null,
      totalCleanDurationSeconds: null,
      pmsCleanDeferred: false,
      lastAppCleanAt: null,
    },
  });
  await resetRoomChecklist(room.id);
}
