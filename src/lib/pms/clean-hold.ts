import { CleaningOutcome, CleaningStatus, GuestStayStatus, RoomStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate } from "@/lib/business-day";
import { enqueuePortalMarkClean, schedulePortalWriteProcessing } from "@/lib/pms/portal-write";

/** Guest still on the folio — PMS Clean write should wait for checkout. */
export function isGuestOccupying(guestStatus: GuestStayStatus | null | undefined) {
  return (
    guestStatus === GuestStayStatus.OCCUPIED ||
    guestStatus === GuestStayStatus.STAYOVER ||
    guestStatus === GuestStayStatus.DEPARTING ||
    guestStatus === GuestStayStatus.ARRIVING
  );
}

/** Clean hold applies only to an occupied room that is departing, not stayovers or other stays. */
export function isDepartingGuest(guestStatus: GuestStayStatus | null | undefined) {
  return guestStatus === GuestStayStatus.DEPARTING;
}

export function isGuestVacated(guestStatus: GuestStayStatus | null | undefined) {
  return (
    guestStatus === GuestStayStatus.VACANT ||
    guestStatus === GuestStayStatus.CHECKED_OUT ||
    guestStatus == null
  );
}

export async function hotelProtectsCleanThroughCheckout(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { protectCleanThroughCheckout: true },
  });
  return hotel?.protectCleanThroughCheckout !== false;
}

export async function wasCleanedOnOpenBusinessDay(input: {
  hotelId: string;
  lastAppCleanAt: Date | null | undefined;
  timezone?: string | null;
  openBusinessDate?: Date | null;
}) {
  return cleanedOnOpenBusinessDay(input);
}

async function cleanedOnOpenBusinessDay(input: {
  hotelId: string;
  lastAppCleanAt: Date | null | undefined;
  timezone?: string | null;
  openBusinessDate?: Date | null;
}) {
  if (!input.lastAppCleanAt) return false;
  const hotel =
    input.timezone != null && input.openBusinessDate != null
      ? { timezone: input.timezone, businessDate: input.openBusinessDate }
      : await prisma.hotel.findUnique({
          where: { id: input.hotelId },
          select: { timezone: true, businessDate: true },
        });
  if (!hotel) return false;
  const open = hotel.businessDate ?? businessDate(new Date(), hotel.timezone);
  const cleanedDay = businessDate(input.lastAppCleanAt, hotel.timezone);
  return cleanedDay.getTime() === open.getTime();
}

/**
 * Clean hold is only for a room that was occupied departing when it was cleaned today.
 * After checkout the guest status is no longer departing, so the cleaning session is the record.
 */
export async function cleanedWhileDepartingToday(input: {
  hotelId: string;
  roomId: string;
  lastAppCleanAt: Date | null | undefined;
  previousGuestStatus?: GuestStayStatus | null;
  timezone?: string | null;
  openBusinessDate?: Date | null;
}) {
  const cleanedToday = await cleanedOnOpenBusinessDay(input);
  if (!cleanedToday) return false;
  if (isDepartingGuest(input.previousGuestStatus)) return true;

  const hotel =
    input.timezone != null && input.openBusinessDate != null
      ? { timezone: input.timezone, businessDate: input.openBusinessDate }
      : await prisma.hotel.findUnique({
          where: { id: input.hotelId },
          select: { timezone: true, businessDate: true },
        });
  if (!hotel) return false;
  const open = hotel.businessDate ?? businessDate(new Date(), hotel.timezone);
  const session = await prisma.cleaningSession.findFirst({
    where: {
      hotelId: input.hotelId,
      roomId: input.roomId,
      businessDate: open,
      finishedAt: { not: null },
      outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] },
    },
    orderBy: { finishedAt: "desc" },
    select: { assignedGuestStatus: true },
  });
  return session?.assignedGuestStatus === GuestStayStatus.DEPARTING;
}

/**
 * After Mark Clean in HouseKeepAI: write PMS now if vacant, otherwise defer until checkout.
 */
export async function enqueuePortalMarkCleanWhenReady(input: {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  guestStatus: GuestStayStatus | null | undefined;
}) {
  const protect = await hotelProtectsCleanThroughCheckout(input.hotelId);
  const departing = protect && isDepartingGuest(input.guestStatus);

  if (departing) {
    await prisma.room.update({
      where: { id: input.roomId },
      data: {
        lastAppCleanAt: new Date(),
        pmsCleanDeferred: true,
      },
    });
    console.info(
      `[clean-hold] deferred PMS Mark Clean room=${input.roomNumber} hotel=${input.hotelId} (still occupied)`
    );
    return { deferred: true as const, jobs: [] };
  }

  await prisma.room.update({
    where: { id: input.roomId },
    data: {
      lastAppCleanAt: new Date(),
      pmsCleanDeferred: false,
    },
  });
  const jobs = await enqueuePortalMarkClean({
    hotelId: input.hotelId,
    roomId: input.roomId,
    roomNumber: input.roomNumber,
  });
  schedulePortalWriteProcessing(input.hotelId);
  return { deferred: false as const, jobs };
}

/**
 * When PMS import would mark Vacant Dirty after an early HouseKeepAI clean, keep Clean
 * and re-queue PMS write-back.
 */
export async function shouldHoldCleanAgainstCheckoutDirty(input: {
  hotelId: string;
  roomId: string;
  previousGuestStatus: GuestStayStatus;
  previousStatus: RoomStatus;
  incomingStatus: RoomStatus | null | undefined;
  incomingGuestStatus: GuestStayStatus | null | undefined;
  lastAppCleanAt: Date | null;
  pmsCleanDeferred: boolean;
  protectCleanThroughCheckout: boolean;
  timezone: string;
  openBusinessDate: Date | null;
}): Promise<boolean> {
  if (!input.protectCleanThroughCheckout) return false;
  if (input.incomingStatus !== RoomStatus.VACANT_DIRTY) return false;

  const nextGuest = input.incomingGuestStatus ?? input.previousGuestStatus;
  const vacated = isGuestVacated(nextGuest);
  const stillClean =
    input.previousStatus === RoomStatus.VACANT_CLEAN ||
    input.previousStatus === RoomStatus.INSPECTED ||
    input.previousStatus === RoomStatus.READY_TO_INSPECT;

  const departingClean = await cleanedWhileDepartingToday({
    hotelId: input.hotelId,
    roomId: input.roomId,
    lastAppCleanAt: input.lastAppCleanAt,
    previousGuestStatus: input.previousGuestStatus,
    timezone: input.timezone,
    openBusinessDate: input.openBusinessDate,
  });

  // A held Clean only covers a same-day checkout of an occupied departing room.
  // Stayovers and every other stay take the PMS dirty status.
  if (input.pmsCleanDeferred && vacated && stillClean && departingClean) return true;

  if (!vacated || !stillClean || !departingClean) return false;
  return true;
}

export function cleanHoldUpdateData() {
  return {
    status: RoomStatus.VACANT_CLEAN,
    cleaningStatus: CleaningStatus.COMPLETED,
    pmsCleanDeferred: false,
    manualLock: true,
  } as const;
}

/** Flush deferred Mark Clean jobs once rooms are vacant. */
export async function flushDeferredPortalMarkCleans(hotelId: string) {
  const protect = await hotelProtectsCleanThroughCheckout(hotelId);
  if (!protect) return { flushed: 0 };

  const rooms = await prisma.room.findMany({
    where: {
      hotelId,
      pmsCleanDeferred: true,
      guestStatus: { in: [GuestStayStatus.VACANT, GuestStayStatus.CHECKED_OUT] },
    },
    select: { id: true, number: true, status: true, lastAppCleanAt: true, guestStatus: true },
  });
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true, businessDate: true },
  });

  let flushed = 0;
  for (const room of rooms) {
    const stillClean =
      room.status === RoomStatus.VACANT_CLEAN ||
      room.status === RoomStatus.INSPECTED ||
      room.status === RoomStatus.READY_TO_INSPECT;
    const departingClean = await cleanedWhileDepartingToday({
      hotelId,
      roomId: room.id,
      lastAppCleanAt: room.lastAppCleanAt,
      previousGuestStatus: room.guestStatus,
      timezone: hotel?.timezone,
      openBusinessDate: hotel?.businessDate ?? null,
    });
    await prisma.room.update({
      where: { id: room.id },
      data: { pmsCleanDeferred: false },
    });
    if (!stillClean || !departingClean) continue;
    await enqueuePortalMarkClean({
      hotelId,
      roomId: room.id,
      roomNumber: room.number,
    });
    flushed += 1;
  }
  if (flushed) {
    schedulePortalWriteProcessing(hotelId);
    console.info(`[clean-hold] flushed ${flushed} deferred Mark Clean job(s) hotel=${hotelId}`);
  }
  return { flushed };
}
