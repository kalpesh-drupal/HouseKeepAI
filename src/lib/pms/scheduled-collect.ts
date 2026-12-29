import { PmsProvider, PmsSyncStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  intervalElapsed,
  nightAttemptAllowed,
  nightWindow,
  pendingNightRun,
} from "@/lib/pms/collect-schedule";

/** Temporary marker left by the Collect button overnight. The agent removes it when it runs. */
const REQUEST_ACTION = "PORTAL_COLLECT_REQUEST";

type ScheduledConnection = {
  hotelId: string;
  provider: PmsProvider;
  lastSyncAt: Date | null;
  syncIntervalMinutes: number;
  hotel: { timezone: string };
};

/** Ask the agent for one collect now. Returns false in daytime, when the normal interval applies. */
export async function requestNightCollect(hotelId: string, provider: PmsProvider, now = new Date()) {
  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId }, select: { timezone: true } });
  if (!hotel || !nightWindow(now, hotel.timezone)) return false;
  await prisma.pmsSyncLog.deleteMany({ where: { hotelId, provider, action: REQUEST_ACTION } });
  await prisma.pmsSyncLog.create({
    data: { hotelId, provider, action: REQUEST_ACTION, status: PmsSyncStatus.PARTIAL, createdAt: now },
  });
  return true;
}

async function failuresSince(conn: ScheduledConnection, since: Date) {
  const rows = await prisma.pmsSyncLog.findMany({
    where: {
      hotelId: conn.hotelId,
      provider: conn.provider,
      action: "PORTAL_COLLECT",
      status: PmsSyncStatus.FAILED,
      createdAt: { gte: since },
    },
    select: { createdAt: true },
  });
  return rows.map((row) => row.createdAt);
}

async function takeNightRequest(conn: ScheduledConnection, nightStart: Date) {
  const where = { hotelId: conn.hotelId, provider: conn.provider, action: REQUEST_ACTION };
  const request = await prisma.pmsSyncLog.findFirst({
    where,
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!request) return false;
  await prisma.pmsSyncLog.deleteMany({ where });
  return request.createdAt >= nightStart && (!conn.lastSyncAt || conn.lastSyncAt < request.createdAt);
}

/** Run an automatic portal collect if the schedule says it is due. Returns null when skipped. */
export async function runScheduledPortalCollect(conn: ScheduledConnection, now = new Date()) {
  const night = nightWindow(now, conn.hotel.timezone);
  if (!night) {
    if (!intervalElapsed(conn.lastSyncAt, conn.syncIntervalMinutes, now)) return null;
    const { runPortalCollect } = await import("@/lib/pms/portal-collect");
    return runPortalCollect(conn.hotelId, conn.provider);
  }

  let due = await takeNightRequest(conn, night.start);
  if (!due) {
    const run = pendingNightRun(night, conn.lastSyncAt);
    due = run ? nightAttemptAllowed(await failuresSince(conn, run), now) : false;
  }
  if (!due) return null;

  const before = (await failuresSince(conn, night.start)).length;
  const { runPortalCollect } = await import("@/lib/pms/portal-collect");
  try {
    return await runPortalCollect(conn.hotelId, conn.provider);
  } catch (err) {
    // Count every failure so an unlogged error cannot retry all night.
    if ((await failuresSince(conn, night.start)).length <= before) {
      await prisma.pmsSyncLog.create({
        data: {
          hotelId: conn.hotelId,
          provider: conn.provider,
          action: "PORTAL_COLLECT",
          status: PmsSyncStatus.FAILED,
          message: err instanceof Error ? err.message : "Portal collect failed",
        },
      });
    }
    throw err;
  }
}
