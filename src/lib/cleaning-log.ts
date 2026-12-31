import { CleaningOutcome, CleaningTaskRole, GuestStayStatus, RoomStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate } from "@/lib/business-day";

async function hotelZone(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  return hotel?.timezone;
}

async function housekeeperName(housekeeperId: string | null | undefined) {
  if (!housekeeperId) return null;
  const user = await prisma.user.findUnique({
    where: { id: housekeeperId },
    select: { name: true },
  });
  return user?.name ?? null;
}

/** A second Start within this window of a Restarted row is the same clean, not a new one. */
const RESTART_CHAIN_MS = 5000;
/** Shorter than this, a second finished row is a duplicate tap, not another clean. */
const DUPLICATE_CLEAN_SECONDS = 15;

export async function beginCleaningSession(input: {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  housekeeperId: string | null;
  startedAt?: Date;
  taskRole?: CleaningTaskRole;
  assignedStatus?: RoomStatus | null;
  assignedGuestStatus?: GuestStayStatus | null;
}): Promise<{ resumed: boolean; startedAt: Date }> {
  const startedAt = input.startedAt ?? new Date();
  const taskRole = input.taskRole ?? CleaningTaskRole.SOLO;
  const open = await prisma.cleaningSession.findMany({
    where: { roomId: input.roomId, finishedAt: null, taskRole },
    orderBy: { startedAt: "asc" },
  });
  // Keep the original clock. A second Start (PMS flipped the room back to dirty,
  // or the first request was retried) must not close the real clean as Restarted.
  if (open.length > 0) {
    const keep = open[0];
    const extraIds = open.slice(1).map((session) => session.id);
    if (extraIds.length) {
      await prisma.cleaningSession.deleteMany({
        where: { id: { in: extraIds }, finishedAt: null },
      });
    }
    if (!keep.assignedGuestStatus && input.assignedGuestStatus) {
      await prisma.cleaningSession.update({
        where: { id: keep.id },
        data: {
          assignedStatus: keep.assignedStatus ?? input.assignedStatus ?? undefined,
          assignedGuestStatus: input.assignedGuestStatus,
        },
      });
    }
    return { resumed: true, startedAt: keep.startedAt };
  }

  const zone = await hotelZone(input.hotelId);
  await prisma.cleaningSession.create({
    data: {
      hotelId: input.hotelId,
      roomId: input.roomId,
      roomNumber: input.roomNumber,
      housekeeperId: input.housekeeperId,
      housekeeperName: await housekeeperName(input.housekeeperId),
      taskRole,
      businessDate: businessDate(startedAt, zone),
      startedAt,
      assignedStatus: input.assignedStatus ?? undefined,
      assignedGuestStatus: input.assignedGuestStatus ?? undefined,
    },
  });
  return { resumed: false, startedAt };
}

/**
 * If Start was tapped again and the previous session was closed as Restarted
 * a few seconds earlier, the clean really began at that earlier start.
 */
async function absorbImmediateRestart(roomId: string, taskRole: CleaningTaskRole, startedAt: Date) {
  let cursor = startedAt;
  const absorbed: string[] = [];
  const rows = await prisma.cleaningSession.findMany({
    where: { roomId, taskRole, outcome: CleaningOutcome.RESTARTED, finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    take: 5,
  });
  for (const row of rows) {
    if (!row.finishedAt) continue;
    if (Math.abs(row.finishedAt.getTime() - cursor.getTime()) > RESTART_CHAIN_MS) break;
    if (row.startedAt.getTime() >= cursor.getTime()) break;
    cursor = row.startedAt;
    absorbed.push(row.id);
  }
  if (absorbed.length) {
    await prisma.cleaningSession.deleteMany({ where: { id: { in: absorbed } } });
  }
  return cursor;
}

export async function finishCleaningSession(input: {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  housekeeperId: string | null;
  cleaningStartedAt: Date | null;
  outcome: "CLEAN" | "READY_TO_INSPECT";
  taskRole?: CleaningTaskRole;
}): Promise<number> {
  const finishedAt = new Date();
  const outcome = input.outcome === "CLEAN" ? CleaningOutcome.CLEAN : CleaningOutcome.READY_TO_INSPECT;
  const taskRole = input.taskRole ?? CleaningTaskRole.SOLO;
  const open = await prisma.cleaningSession.findFirst({
    where: { roomId: input.roomId, finishedAt: null, taskRole },
    orderBy: { startedAt: "desc" },
  });

  if (open) {
    const startedAt = await absorbImmediateRestart(input.roomId, taskRole, open.startedAt);
    const durationSeconds = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000));
    if (durationSeconds < DUPLICATE_CLEAN_SECONDS) {
      const prior = await prisma.cleaningSession.findFirst({
        where: {
          roomId: input.roomId,
          id: { not: open.id },
          taskRole,
          businessDate: open.businessDate,
          outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT, CleaningOutcome.RESTARTED] },
          durationSeconds: { gte: DUPLICATE_CLEAN_SECONDS },
        },
        select: { id: true },
      });
      if (prior) {
        await prisma.cleaningSession.deleteMany({ where: { id: open.id, finishedAt: null } });
        return durationSeconds;
      }
    }
    // Prefer the assigned cleaner on the open session so later unassign/reassign
    // cannot rewrite who cleaned the room for reports.
    const housekeeperId = open.housekeeperId ?? input.housekeeperId;
    await prisma.cleaningSession.updateMany({
      where: { id: open.id, finishedAt: null },
      data: {
        startedAt,
        finishedAt,
        durationSeconds,
        outcome,
        housekeeperId,
        housekeeperName: open.housekeeperName ?? (await housekeeperName(housekeeperId)),
      },
    });
    return durationSeconds;
  }

  // Always write a finished session so desk mark-clean / ready-to-inspect still
  // appears under the housekeeper for that business day.
  const startedAt = input.cleaningStartedAt ?? finishedAt;
  const zone = await hotelZone(input.hotelId);
  const durationSeconds = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000));
  if (durationSeconds < DUPLICATE_CLEAN_SECONDS) {
    const prior = await prisma.cleaningSession.findFirst({
      where: {
        roomId: input.roomId,
        taskRole,
        businessDate: businessDate(startedAt, zone),
        outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] },
        durationSeconds: { gte: DUPLICATE_CLEAN_SECONDS },
      },
      select: { id: true },
    });
    if (prior) return durationSeconds;
  }
  await prisma.cleaningSession.create({
    data: {
      hotelId: input.hotelId,
      roomId: input.roomId,
      roomNumber: input.roomNumber,
      housekeeperId: input.housekeeperId,
      housekeeperName: await housekeeperName(input.housekeeperId),
      taskRole,
      businessDate: businessDate(startedAt, zone),
      startedAt,
      finishedAt,
      durationSeconds,
      outcome,
    },
  });
  return durationSeconds;
}

/** Close beds, rest, or bathroom timers left open after the room was finished. */
export async function closeOpenRoomSessions(input: {
  roomId: string;
  outcome: "CLEAN" | "READY_TO_INSPECT";
}) {
  const finishedAt = new Date();
  const outcome = input.outcome === "CLEAN" ? CleaningOutcome.CLEAN : CleaningOutcome.READY_TO_INSPECT;
  const open = await prisma.cleaningSession.findMany({
    where: { roomId: input.roomId, finishedAt: null },
  });
  for (const session of open) {
    const durationSeconds = Math.max(
      0,
      Math.round((finishedAt.getTime() - session.startedAt.getTime()) / 1000)
    );
    await prisma.cleaningSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: { finishedAt, durationSeconds, outcome },
    });
  }
}

/** Store the summed labor time for a finished team clean. */
export async function recordTeamTotalSession(input: {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  durationSeconds: number;
  outcome: "CLEAN" | "READY_TO_INSPECT";
}) {
  const finishedAt = new Date();
  const zone = await hotelZone(input.hotelId);
  const day = businessDate(finishedAt, zone);
  const parts = await prisma.cleaningSession.findMany({
    where: {
      roomId: input.roomId,
      businessDate: day,
      taskRole: { in: [CleaningTaskRole.BEDS, CleaningTaskRole.REST, CleaningTaskRole.BATH] },
      finishedAt: { not: null },
    },
    orderBy: { startedAt: "asc" },
  });
  const startedAt = parts[0]?.startedAt ?? finishedAt;
  const outcome = input.outcome === "CLEAN" ? CleaningOutcome.CLEAN : CleaningOutcome.READY_TO_INSPECT;
  const existing = await prisma.cleaningSession.findFirst({
    where: { roomId: input.roomId, businessDate: day, taskRole: CleaningTaskRole.TOTAL },
    select: { id: true },
  });
  const data = {
    hotelId: input.hotelId,
    roomId: input.roomId,
    roomNumber: input.roomNumber,
    housekeeperId: null as string | null,
    housekeeperName: "Team total",
    taskRole: CleaningTaskRole.TOTAL,
    businessDate: day,
    startedAt,
    finishedAt,
    durationSeconds: Math.max(0, input.durationSeconds),
    outcome,
  };
  if (existing) {
    await prisma.cleaningSession.update({ where: { id: existing.id }, data });
    return;
  }
  await prisma.cleaningSession.create({ data });
}
