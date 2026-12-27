import {
  CleaningOutcome,
  CleaningStatus,
  CleaningStyle,
  CleaningTaskRole,
  CleaningWorkflow,
  GuestStayStatus,
  PublicAreaStatus,
  RoomStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { finalizeForgottenRoom, markRoomDirty, type RoomWork } from "@/lib/room-cleaning";
import { getHotelCleaningStyle, isTeamAssigned, teamPartsComplete } from "@/lib/cleaning-style";
import { getHotelCleaningWorkflow } from "@/lib/cleaning-workflow";

const MIN_REAL_CLEAN_SECONDS = 120;
const MAX_REAL_CLEAN_SECONDS = 2 * 3600;
const CARRYOVER_MATCH_MS = 5000;

export type StayCleanBucket = "stayover" | "checkout";

export function stayCleanBucket(guest: GuestStayStatus | null | undefined): StayCleanBucket {
  if (guest === GuestStayStatus.STAYOVER || guest === GuestStayStatus.OCCUPIED) return "stayover";
  return "checkout";
}

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function realDurations(values: Array<number | null | undefined>) {
  return values.filter(
    (value): value is number =>
      typeof value === "number" && value >= MIN_REAL_CLEAN_SECONDS && value <= MAX_REAL_CLEAN_SECONDS
  );
}

export async function typicalCleanSeconds(input: {
  hotelId: string;
  businessDate: Date;
  housekeeperId?: string | null;
  guestStatus?: GuestStayStatus | null;
  estimatedMinutes?: number | null;
  taskRole?: CleaningTaskRole;
}) {
  const sessions = await prisma.cleaningSession.findMany({
    where: {
      hotelId: input.hotelId,
      businessDate: input.businessDate,
      outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] },
      taskRole:
        input.taskRole && input.taskRole !== CleaningTaskRole.SOLO
          ? input.taskRole
          : CleaningTaskRole.SOLO,
      durationSeconds: { not: null },
    },
    select: {
      durationSeconds: true,
      housekeeperId: true,
      assignedGuestStatus: true,
      taskRole: true,
    },
  });

  const bucket = stayCleanBucket(input.guestStatus);
  const inBucket = sessions.filter((session) => stayCleanBucket(session.assignedGuestStatus) === bucket);
  const housekeeperBucket = realDurations(
    inBucket.filter((session) => session.housekeeperId && session.housekeeperId === input.housekeeperId).map((session) => session.durationSeconds)
  );
  const hotelBucket = realDurations(inBucket.map((session) => session.durationSeconds));
  const housekeeperAny = realDurations(
    sessions.filter((session) => session.housekeeperId && session.housekeeperId === input.housekeeperId).map((session) => session.durationSeconds)
  );
  const hotelAny = realDurations(sessions.map((session) => session.durationSeconds));

  const picked =
    median(housekeeperBucket) ??
    median(hotelBucket) ??
    median(housekeeperAny) ??
    median(hotelAny) ??
    Math.max(8, input.estimatedMinutes ?? 30) * 60;

  if (input.taskRole === CleaningTaskRole.BEDS || input.taskRole === CleaningTaskRole.REST || input.taskRole === CleaningTaskRole.BATH) {
    return Math.max(5 * 60, Math.round(picked / 2));
  }
  return picked;
}

async function closeSessionWithTypicalTime(input: {
  sessionId: string;
  startedAt: Date;
  durationSeconds: number;
  outcome: CleaningOutcome;
  housekeeperId: string | null;
  housekeeperName: string | null;
  auditAt: Date;
}) {
  const finishedAt = new Date(
    Math.min(input.auditAt.getTime(), input.startedAt.getTime() + input.durationSeconds * 1000)
  );
  await prisma.cleaningSession.updateMany({
    where: { id: input.sessionId, finishedAt: null },
    data: {
      finishedAt,
      durationSeconds: input.durationSeconds,
      outcome: input.outcome,
      housekeeperId: input.housekeeperId,
      housekeeperName: input.housekeeperName,
    },
  });
}

function asRoomWork(room: {
  id: string;
  hotelId: string;
  number: string;
  status: RoomStatus;
  cleaningStatus: CleaningStatus;
  guestStatus: GuestStayStatus;
  housekeeperId: string | null;
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
  bathHousekeeperId: string | null;
  bedsCompletedAt: Date | null;
  restCompletedAt: Date | null;
  bathCompletedAt: Date | null;
  bedsDurationSeconds: number | null;
  restDurationSeconds: number | null;
  bathDurationSeconds: number | null;
  totalCleanDurationSeconds: number | null;
  inspectorId: string | null;
  cleaningStartedAt: Date | null;
}): RoomWork {
  return room;
}

/**
 * Night audit: finish rooms that were started and never marked.
 * Duration comes from other real cleans that day with the same stay type.
 * Nothing is left running into the next business day.
 */
export async function finishForgottenCleansAtDayClose(hotelId: string, closingDate: Date, auditAt: Date) {
  const [workflow, style, rooms, publicAreas] = await Promise.all([
    getHotelCleaningWorkflow(hotelId),
    getHotelCleaningStyle(hotelId),
    prisma.room.findMany({ where: { hotelId } }),
    prisma.publicArea.findMany({ where: { hotelId, active: true } }),
  ]);
  const roomOutcome =
    workflow === CleaningWorkflow.INSPECT ? CleaningOutcome.READY_TO_INSPECT : CleaningOutcome.CLEAN;
  const finishOutcome = roomOutcome === CleaningOutcome.READY_TO_INSPECT ? "READY_TO_INSPECT" : "CLEAN";

  for (const room of rooms) {
    const openSessions = await prisma.cleaningSession.findMany({
      where: { roomId: room.id, finishedAt: null },
      orderBy: { startedAt: "asc" },
    });
    const started = room.status === RoomStatus.CLEANING || room.cleaningStatus === CleaningStatus.IN_PROGRESS || openSessions.length > 0;
    if (!started) continue;

    const teamRoom =
      style === CleaningStyle.TEAM &&
      isTeamAssigned({
        bedHousekeeperId: room.bedHousekeeperId,
        restHousekeeperId: room.restHousekeeperId,
        bathHousekeeperId: room.bathHousekeeperId,
      });

    if (teamRoom) {
      let nextBeds = room.bedsCompletedAt;
      let nextRest = room.restCompletedAt;
      let nextBath = room.bathCompletedAt;
      let bedsDuration = room.bedsDurationSeconds;
      let restDuration = room.restDurationSeconds;
      let bathDuration = room.bathDurationSeconds;

      for (const session of openSessions) {
        const durationSeconds = await typicalCleanSeconds({
          hotelId,
          businessDate: session.businessDate,
          housekeeperId: session.housekeeperId,
          guestStatus: session.assignedGuestStatus ?? room.guestStatus,
          estimatedMinutes: room.estimatedMinutes,
          taskRole: session.taskRole,
        });
        await closeSessionWithTypicalTime({
          sessionId: session.id,
          startedAt: session.startedAt,
          durationSeconds,
          outcome: CleaningOutcome.CLEAN,
          housekeeperId: session.housekeeperId ?? room.housekeeperId,
          housekeeperName: session.housekeeperName,
          auditAt,
        });
        if (session.taskRole === CleaningTaskRole.BEDS) {
          nextBeds = auditAt;
          bedsDuration = durationSeconds;
        } else if (session.taskRole === CleaningTaskRole.REST) {
          nextRest = auditAt;
          restDuration = durationSeconds;
        } else if (session.taskRole === CleaningTaskRole.BATH) {
          nextBath = auditAt;
          bathDuration = durationSeconds;
        }
      }

      const partsDone = teamPartsComplete({
        bedsCompletedAt: nextBeds,
        restCompletedAt: nextRest,
        bathCompletedAt: nextBath,
        bedHousekeeperId: room.bedHousekeeperId,
        restHousekeeperId: room.restHousekeeperId,
        bathHousekeeperId: room.bathHousekeeperId,
      });

      if (!partsDone) {
        await markRoomDirty(asRoomWork(room));
        continue;
      }

      const totalDuration = (bedsDuration ?? 0) + (restDuration ?? 0) + (bathDuration ?? 0);
      await prisma.room.update({
        where: { id: room.id },
        data: {
          bedsCompletedAt: nextBeds,
          restCompletedAt: nextRest,
          bathCompletedAt: nextBath,
          bedsDurationSeconds: bedsDuration,
          restDurationSeconds: restDuration,
          bathDurationSeconds: bathDuration,
          totalCleanDurationSeconds: totalDuration,
        },
      });
      await prisma.cleaningSession.create({
        data: {
          hotelId,
          roomId: room.id,
          roomNumber: room.number,
          housekeeperId: null,
          housekeeperName: "Team total",
          taskRole: CleaningTaskRole.TOTAL,
          businessDate: closingDate,
          startedAt: openSessions[0]?.startedAt ?? auditAt,
          finishedAt: auditAt,
          durationSeconds: totalDuration,
          outcome: roomOutcome,
        },
      });
      await finalizeForgottenRoom(asRoomWork({ ...room, housekeeperId: room.housekeeperId ?? openSessions[0]?.housekeeperId ?? null }), finishOutcome);
      continue;
    }

    const session = openSessions[0];
    if (session) {
      const durationSeconds = await typicalCleanSeconds({
        hotelId,
        businessDate: session.businessDate,
        housekeeperId: session.housekeeperId ?? room.housekeeperId,
        guestStatus: session.assignedGuestStatus ?? room.guestStatus,
        estimatedMinutes: room.estimatedMinutes,
        taskRole: CleaningTaskRole.SOLO,
      });
      await closeSessionWithTypicalTime({
        sessionId: session.id,
        startedAt: session.startedAt,
        durationSeconds,
        outcome: roomOutcome,
        housekeeperId: session.housekeeperId ?? room.housekeeperId,
        housekeeperName: session.housekeeperName,
        auditAt,
      });
      for (const extra of openSessions.slice(1)) {
        await prisma.cleaningSession.deleteMany({ where: { id: extra.id, finishedAt: null } });
      }
    } else if (room.cleaningStartedAt) {
      const durationSeconds = await typicalCleanSeconds({
        hotelId,
        businessDate: closingDate,
        housekeeperId: room.housekeeperId,
        guestStatus: room.guestStatus,
        estimatedMinutes: room.estimatedMinutes,
      });
      const finishedAt = new Date(
        Math.min(auditAt.getTime(), room.cleaningStartedAt.getTime() + durationSeconds * 1000)
      );
      await prisma.cleaningSession.create({
        data: {
          hotelId,
          roomId: room.id,
          roomNumber: room.number,
          housekeeperId: room.housekeeperId,
          housekeeperName: room.housekeeperId
            ? (await prisma.user.findUnique({ where: { id: room.housekeeperId }, select: { name: true } }))?.name ?? null
            : null,
          taskRole: CleaningTaskRole.SOLO,
          businessDate: closingDate,
          startedAt: room.cleaningStartedAt,
          finishedAt,
          durationSeconds,
          outcome: roomOutcome,
          assignedStatus: RoomStatus.VACANT_DIRTY,
          assignedGuestStatus: room.guestStatus,
        },
      });
    } else {
      await markRoomDirty(asRoomWork(room));
      continue;
    }

    await finalizeForgottenRoom(
      asRoomWork({
        ...room,
        housekeeperId: room.housekeeperId ?? session?.housekeeperId ?? null,
      }),
      finishOutcome
    );
  }

  for (const area of publicAreas) {
    const open = await prisma.publicAreaCleaningSession.findFirst({
      where: { publicAreaId: area.id, finishedAt: null },
      orderBy: { startedAt: "asc" },
    });
    if (!open && area.status !== PublicAreaStatus.CLEANING) continue;
    const durationSeconds = Math.max(5, area.estimatedMinutes || 20) * 60;
    if (open) {
      const finishedAt = new Date(Math.min(auditAt.getTime(), open.startedAt.getTime() + durationSeconds * 1000));
      await prisma.publicAreaCleaningSession.updateMany({
        where: { id: open.id, finishedAt: null },
        data: {
          finishedAt,
          durationSeconds,
          outcome: CleaningOutcome.CLEAN,
        },
      });
    }
    await prisma.publicArea.update({
      where: { id: area.id },
      data: { status: PublicAreaStatus.CLEAN, cleaningStartedAt: null },
    });
  }
}

export async function closeLeftoverOpenSessions(hotelId: string, currentBusinessDate: Date, auditAt: Date) {
  const openRooms = await prisma.cleaningSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lt: currentBusinessDate } },
  });
  for (const session of openRooms) {
    await prisma.cleaningSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: {
        finishedAt: auditAt,
        durationSeconds: Math.max(0, Math.round((auditAt.getTime() - session.startedAt.getTime()) / 1000)),
        outcome: CleaningOutcome.UNFINISHED,
      },
    });
  }
  const openPublic = await prisma.publicAreaCleaningSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lt: currentBusinessDate } },
  });
  for (const session of openPublic) {
    await prisma.publicAreaCleaningSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: {
        finishedAt: auditAt,
        durationSeconds: Math.max(0, Math.round((auditAt.getTime() - session.startedAt.getTime()) / 1000)),
        outcome: CleaningOutcome.UNFINISHED,
      },
    });
  }
  const openCartFills = await prisma.cartFillSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lt: currentBusinessDate } },
  });
  for (const session of openCartFills) {
    await prisma.cartFillSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: {
        finishedAt: auditAt,
        durationSeconds: Math.max(0, Math.round((auditAt.getTime() - session.startedAt.getTime()) / 1000)),
        outcome: CleaningOutcome.UNFINISHED,
      },
    });
  }

  await prisma.room.updateMany({
    where: {
      hotelId,
      OR: [{ status: RoomStatus.CLEANING }, { cleaningStatus: CleaningStatus.IN_PROGRESS }],
    },
    data: {
      status: RoomStatus.VACANT_DIRTY,
      cleaningStatus: CleaningStatus.NOT_STARTED,
      cleaningStartedAt: null,
    },
  });
  await prisma.publicArea.updateMany({
    where: { hotelId, status: PublicAreaStatus.CLEANING },
    data: { status: PublicAreaStatus.DIRTY, cleaningStartedAt: null },
  });
}

export type OpenCleanAlert = {
  id: string;
  kind: "room" | "public" | "cart";
  label: string;
  href: string;
  startedAt: string;
  lastRoom: boolean;
  finishAction: "mark_clean" | "ready_to_inspect" | "finish_part" | "finish_cart";
};

export async function listOpenCleansForUser(input: {
  hotelId: string;
  userId: string;
}): Promise<OpenCleanAlert[]> {
  const workflow = await getHotelCleaningWorkflow(input.hotelId);
  const rooms = await prisma.room.findMany({
    where: {
      hotelId: input.hotelId,
      OR: [
        { housekeeperId: input.userId },
        { bedHousekeeperId: input.userId },
        { restHousekeeperId: input.userId },
        { bathHousekeeperId: input.userId },
      ],
    },
    select: {
      id: true,
      number: true,
      status: true,
      cleaningStatus: true,
      cleaningStartedAt: true,
      housekeeperId: true,
      bedHousekeeperId: true,
      restHousekeeperId: true,
      bathHousekeeperId: true,
      bedsCompletedAt: true,
      restCompletedAt: true,
      bathCompletedAt: true,
    },
    orderBy: { number: "asc" },
  });

  const startedRooms = rooms.filter(
    (room) => room.status === RoomStatus.CLEANING || room.cleaningStatus === CleaningStatus.IN_PROGRESS
  );
  const remainingDirty = rooms.filter(
    (room) => room.status === RoomStatus.VACANT_DIRTY && room.cleaningStatus !== CleaningStatus.IN_PROGRESS
  );

  const alerts: OpenCleanAlert[] = startedRooms.map((room) => {
    const teamPart =
      room.bedHousekeeperId === input.userId ||
      room.restHousekeeperId === input.userId ||
      room.bathHousekeeperId === input.userId;
    const finishAction =
      teamPart && (room.bedHousekeeperId || room.restHousekeeperId || room.bathHousekeeperId)
        ? "finish_part"
        : workflow === CleaningWorkflow.INSPECT
          ? "ready_to_inspect"
          : "mark_clean";
    return {
      id: room.id,
      kind: "room" as const,
      label: room.number,
      href: `/m/rooms/${room.id}`,
      startedAt: (room.cleaningStartedAt ?? new Date()).toISOString(),
      lastRoom: remainingDirty.length === 0 && startedRooms.length === 1,
      finishAction,
    };
  });

  const areas = await prisma.publicArea.findMany({
    where: { hotelId: input.hotelId, housekeeperId: input.userId, status: PublicAreaStatus.CLEANING, active: true },
    select: { id: true, name: true, cleaningStartedAt: true },
  });
  for (const area of areas) {
    alerts.push({
      id: area.id,
      kind: "public",
      label: area.name,
      href: "/m/housekeeping",
      startedAt: (area.cleaningStartedAt ?? new Date()).toISOString(),
      lastRoom: remainingDirty.length === 0 && startedRooms.length === 0 && areas.length === 1,
      finishAction: "mark_clean",
    });
  }

  const openCart = await prisma.cartFillSession.findFirst({
    where: { hotelId: input.hotelId, housekeeperId: input.userId, finishedAt: null },
    orderBy: { startedAt: "desc" },
  });
  if (openCart) {
    alerts.push({
      id: openCart.id,
      kind: "cart",
      label: "Cart fill",
      href: "/m/housekeeping",
      startedAt: openCart.startedAt.toISOString(),
      lastRoom: remainingDirty.length === 0 && startedRooms.length === 0 && areas.length === 0,
      finishAction: "finish_cart",
    });
  }

  return alerts;
}

/** Move overnight carryover cleans back onto the day the room was started. */
export async function repairOvernightCarryoverCleans(hotelId?: string) {
  const unfinished = await prisma.cleaningSession.findMany({
    where: {
      outcome: CleaningOutcome.UNFINISHED,
      ...(hotelId ? { hotelId } : {}),
    },
    orderBy: { startedAt: "asc" },
  });

  const repaired: Array<{ hotelId: string; roomNumber: string; fromDay: string; durationSeconds: number }> = [];

  for (const session of unfinished) {
    if (!session.finishedAt) continue;
    const carry = await prisma.cleaningSession.findFirst({
      where: {
        roomId: session.roomId,
        id: { not: session.id },
        startedAt: {
          gte: new Date(session.finishedAt.getTime() - CARRYOVER_MATCH_MS),
          lte: new Date(session.finishedAt.getTime() + CARRYOVER_MATCH_MS),
        },
        outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] },
      },
    });
    if (!carry) continue;

    const room = await prisma.room.findUnique({
      where: { id: session.roomId },
      select: { estimatedMinutes: true, guestStatus: true },
    });
    const durationSeconds = await typicalCleanSeconds({
      hotelId: session.hotelId,
      businessDate: session.businessDate,
      housekeeperId: session.housekeeperId,
      guestStatus: session.assignedGuestStatus ?? room?.guestStatus,
      estimatedMinutes: room?.estimatedMinutes,
      taskRole: session.taskRole,
    });
    const finishedAt = new Date(session.startedAt.getTime() + durationSeconds * 1000);

    await prisma.cleaningSession.update({
      where: { id: session.id },
      data: {
        finishedAt,
        durationSeconds,
        outcome: carry.outcome ?? CleaningOutcome.CLEAN,
      },
    });
    await prisma.cleaningSession.delete({ where: { id: carry.id } });
    await prisma.roomDaySnapshot.updateMany({
      where: { roomId: session.roomId, businessDate: session.businessDate },
      data: {
        status: carry.outcome === CleaningOutcome.READY_TO_INSPECT ? RoomStatus.READY_TO_INSPECT : RoomStatus.VACANT_CLEAN,
        cleaningStatus:
          carry.outcome === CleaningOutcome.READY_TO_INSPECT
            ? CleaningStatus.NEEDS_INSPECTION
            : CleaningStatus.COMPLETED,
        housekeeperId: session.housekeeperId,
        housekeeperName: session.housekeeperName,
      },
    });
    repaired.push({
      hotelId: session.hotelId,
      roomNumber: session.roomNumber,
      fromDay: session.businessDate.toISOString().slice(0, 10),
      durationSeconds,
    });
  }

  return repaired;
}
