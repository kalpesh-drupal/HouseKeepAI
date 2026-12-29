import { prisma } from "@/lib/prisma";
import { businessDate, businessDateKey } from "@/lib/business-day";
import { estimatedCleanMinutes } from "@/lib/stay";

/** Estimated clean time per room, including extra time reported on the current business day. */
export async function getCleanEstimator(hotelId: string, now = new Date()) {
  const delays = await prisma.guestRequest.findMany({
    where: {
      hotelId,
      type: "Cleaning delay",
      createdAt: { gte: new Date(now.getTime() - 26 * 3600 * 1000) },
    },
    select: { roomId: true, notes: true, createdAt: true, hotel: { select: { timezone: true } } },
  });

  const extraByRoom = new Map<string, number>();
  for (const delay of delays) {
    const zone = delay.hotel.timezone;
    if (businessDateKey(businessDate(delay.createdAt, zone)) !== businessDateKey(businessDate(now, zone))) continue;
    const extra = Number(delay.notes?.match(/^Taking longer \(\+(\d+) min\)/)?.[1] || 0);
    if (extra) extraByRoom.set(delay.roomId, (extraByRoom.get(delay.roomId) || 0) + extra);
  }

  return (room: { id: string; guestStatus: string }) =>
    estimatedCleanMinutes(room.guestStatus, extraByRoom.get(room.id) || 0);
}
