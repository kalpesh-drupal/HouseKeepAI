import { CleaningOutcome } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate } from "@/lib/business-day";

const DEFAULT_CART_FILL_SECONDS = 15 * 60;
const MAX_LIVE_CART_FILL_SECONDS = 2 * 3600;

async function hotelZone(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  return hotel?.timezone;
}

export async function housekeeperHasRoomAssignment(hotelId: string, userId: string) {
  const assigned = await prisma.room.count({
    where: {
      hotelId,
      OR: [
        { housekeeperId: userId },
        { bedHousekeeperId: userId },
        { restHousekeeperId: userId },
        { bathHousekeeperId: userId },
      ],
    },
  });
  return assigned > 0;
}

export async function getOpenCartFill(hotelId: string, housekeeperId: string) {
  return prisma.cartFillSession.findFirst({
    where: { hotelId, housekeeperId, finishedAt: null },
    orderBy: { startedAt: "desc" },
  });
}

export async function getTodayCartFills(hotelId: string, housekeeperId: string, timezone?: string | null) {
  const day = businessDate(new Date(), timezone);
  return prisma.cartFillSession.findMany({
    where: { hotelId, housekeeperId, businessDate: day },
    orderBy: { startedAt: "asc" },
  });
}

export async function getCartFillBoard(hotelId: string, housekeeperId: string) {
  const timezone = await hotelZone(hotelId);
  const [open, today] = await Promise.all([
    getOpenCartFill(hotelId, housekeeperId),
    getTodayCartFills(hotelId, housekeeperId, timezone),
  ]);
  const finished = today.filter(
    (session) => session.finishedAt && session.outcome === CleaningOutcome.CLEAN
  );
  return {
    startedAt: open?.startedAt ?? null,
    finishedCount: finished.length,
    lastDurationSeconds: finished.at(-1)?.durationSeconds ?? null,
  };
}

export async function startCartFill(input: {
  hotelId: string;
  housekeeperId: string;
  housekeeperName: string | null;
}) {
  const open = await getOpenCartFill(input.hotelId, input.housekeeperId);
  if (open) return { resumed: true as const, session: open };

  const startedAt = new Date();
  const session = await prisma.cartFillSession.create({
    data: {
      hotelId: input.hotelId,
      housekeeperId: input.housekeeperId,
      housekeeperName: input.housekeeperName,
      businessDate: businessDate(startedAt, await hotelZone(input.hotelId)),
      startedAt,
    },
  });
  return { resumed: false as const, session };
}

export async function finishCartFill(input: { hotelId: string; housekeeperId: string }) {
  const open = await getOpenCartFill(input.hotelId, input.housekeeperId);
  if (!open) return null;
  const finishedAt = new Date();
  const durationSeconds = Math.max(0, Math.round((finishedAt.getTime() - open.startedAt.getTime()) / 1000));
  return prisma.cartFillSession.update({
    where: { id: open.id },
    data: {
      finishedAt,
      durationSeconds,
      outcome: CleaningOutcome.CLEAN,
    },
  });
}

async function typicalCartFillSeconds(hotelId: string, businessDateValue: Date) {
  const finished = await prisma.cartFillSession.findMany({
    where: {
      hotelId,
      businessDate: businessDateValue,
      outcome: CleaningOutcome.CLEAN,
      durationSeconds: { gte: 60, lte: MAX_LIVE_CART_FILL_SECONDS },
    },
    select: { durationSeconds: true },
  });
  const values = finished
    .map((row) => row.durationSeconds)
    .filter((value): value is number => typeof value === "number")
    .sort((a, b) => a - b);
  if (values.length === 0) return DEFAULT_CART_FILL_SECONDS;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 === 1 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
}

/** Night audit: close open cart fills on the day they started so time does not run overnight. */
export async function finishOpenCartFillsAtDayClose(hotelId: string, closingDate: Date, auditAt: Date) {
  const open = await prisma.cartFillSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lte: closingDate } },
  });
  for (const session of open) {
    const elapsed = Math.max(0, Math.round((auditAt.getTime() - session.startedAt.getTime()) / 1000));
    const durationSeconds =
      elapsed > 0 && elapsed <= MAX_LIVE_CART_FILL_SECONDS
        ? elapsed
        : await typicalCartFillSeconds(hotelId, session.businessDate);
    const finishedAt = new Date(
      Math.min(auditAt.getTime(), session.startedAt.getTime() + durationSeconds * 1000)
    );
    await prisma.cartFillSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: {
        finishedAt,
        durationSeconds,
        outcome: CleaningOutcome.CLEAN,
      },
    });
  }
}
