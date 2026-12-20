import { PmsProvider, PmsSyncStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate, periodInstantRange } from "@/lib/business-day";

const KEEP_DAYS = 7;

export async function prunePmsLogs(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const today = businessDate(new Date(), hotel?.timezone);
  const oldest = new Date(today);
  oldest.setUTCDate(oldest.getUTCDate() - (KEEP_DAYS - 1));
  const range = periodInstantRange(oldest, "day", hotel?.timezone);
  await prisma.pmsSyncLog.deleteMany({
    where: { hotelId, createdAt: { lt: range.start } },
  });
}

export async function savePmsActivity(input: {
  hotelId: string;
  provider: PmsProvider;
  action: string;
  records?: number;
  status: PmsSyncStatus;
  message: string;
  detail?: string | null;
}) {
  await prunePmsLogs(input.hotelId);
  return prisma.pmsSyncLog.create({
    data: {
      hotelId: input.hotelId,
      provider: input.provider,
      action: input.action,
      records: input.records ?? 0,
      status: input.status,
      message: input.message,
      detail: input.detail || null,
    },
  });
}

export function collectDetail(
  actions: { room: string; read: string; did: string }[] | undefined
) {
  if (!actions?.length) return null;
  return actions.map((row) => `Room ${row.room}: read ${row.read}. ${row.did}`).join("\n");
}

export function writeDetail(
  rooms: { roomNumber: string; ok: boolean; error?: string; condition?: string }[]
) {
  if (!rooms.length) return null;
  return rooms
    .map((room) => {
      const condition = room.condition ? `${room.condition} ` : "";
      return room.ok
        ? `Room ${room.roomNumber}: wrote ${condition}to PMS.`
        : `Room ${room.roomNumber}: write failed. ${room.error || "Unknown error"}`;
    })
    .join("\n");
}
