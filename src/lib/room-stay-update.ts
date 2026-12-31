import { CleaningStatus, GuestStayStatus, RoomStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate, businessDateKey } from "@/lib/business-day";
import { estimatedCleanMinutes } from "@/lib/stay";
import { markRoomDirty, type RoomWork } from "@/lib/room-cleaning";

export const DESK_STAY_STATUSES = [
  GuestStayStatus.CHECKED_OUT,
  GuestStayStatus.DEPARTING,
  GuestStayStatus.STAYOVER,
] as const;

export type DeskStayStatus = (typeof DESK_STAY_STATUSES)[number];

export function isDeskStayStatus(value: string): value is DeskStayStatus {
  return (DESK_STAY_STATUSES as readonly string[]).includes(value);
}

function nextBusinessDay(day: Date) {
  const next = new Date(day);
  next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

function departureOnOrBefore(departure: Date | null, businessDay: Date) {
  if (!departure) return true;
  return businessDateKey(departure) <= businessDateKey(businessDay);
}

/**
 * Front desk stay change after the morning report.
 * Early checkout of a stayover that was already cleaned marks the room dirty for a checkout clean.
 * A departing room cleaned today stays clean when the guest leaves.
 */
export async function setRoomGuestStay(room: RoomWork & {
  departureDate: Date | null;
  doNotDisturb: boolean;
}, stay: DeskStayStatus) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: room.hotelId },
    select: { timezone: true, businessDate: true },
  });
  const today = hotel?.businessDate ?? businessDate(new Date(), hotel?.timezone);
  const wasStayoverClean =
    (room.guestStatus === GuestStayStatus.STAYOVER ||
      room.guestStatus === GuestStayStatus.OCCUPIED ||
      room.guestStatus === GuestStayStatus.ARRIVING) &&
    (room.status === RoomStatus.VACANT_CLEAN ||
      room.status === RoomStatus.INSPECTED ||
      room.status === RoomStatus.READY_TO_INSPECT);
  const cleaningNow =
    room.status === RoomStatus.CLEANING || room.cleaningStatus === CleaningStatus.IN_PROGRESS;

  const departureDate =
    stay === GuestStayStatus.STAYOVER
      ? departureOnOrBefore(room.departureDate, today)
        ? nextBusinessDay(today)
        : room.departureDate
      : today;

  await prisma.room.update({
    where: { id: room.id },
    data: {
      guestStatus: stay,
      departureDate,
      estimatedMinutes: estimatedCleanMinutes(stay),
      manualLock: true,
      ...(stay === GuestStayStatus.CHECKED_OUT ? { doNotDisturb: false } : {}),
    },
  });

  if (stay === GuestStayStatus.CHECKED_OUT && wasStayoverClean && !cleaningNow) {
    await markRoomDirty({ ...room, guestStatus: stay });
    return { guestStatus: stay, markedDirty: true };
  }

  return { guestStatus: stay, markedDirty: false };
}
