import { CleaningStatus, GuestStayStatus, RoomStatus } from "@prisma/client";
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
 * After Mark Clean in HouseKeepAI: write PMS now if vacant, otherwise defer until checkout.
 */
export async function enqueuePortalMarkCleanWhenReady(input: {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  guestStatus: GuestStayStatus | null | undefined;
}) {
  const protect = await hotelProtectsCleanThroughCheckout(input.hotelId);
  const occupied = protect && isGuestOccupying(input.guestStatus);

  if (occupied) {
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
  const wasOccupying = isGuestOccupying(input.previousGuestStatus);
  const stillClean =
    input.previousStatus === RoomStatus.VACANT_CLEAN ||
    input.previousStatus === RoomStatus.INSPECTED ||
    input.previousStatus === RoomStatus.READY_TO_INSPECT;

  // A deferred Clean only survives while HouseKeepAI still shows the room clean.
  // A later PMS Dirty means the room needs cleaning again, even if checkout is pending.
  if (input.pmsCleanDeferred && vacated && stillClean) return true;

  if (!vacated || !wasOccupying || !stillClean) return false;

  const cleanedToday = await cleanedOnOpenBusinessDay({
    hotelId: input.hotelId,
    lastAppCleanAt: input.lastAppCleanAt,
    timezone: input.timezone,
    openBusinessDate: input.openBusinessDate,
  });
  return cleanedToday;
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
    select: { id: true, number: true, status: true },
  });

  let flushed = 0;
  for (const room of rooms) {
    const stillClean =
      room.status === RoomStatus.VACANT_CLEAN ||
      room.status === RoomStatus.INSPECTED ||
      room.status === RoomStatus.READY_TO_INSPECT;
    await prisma.room.update({
      where: { id: room.id },
      data: { pmsCleanDeferred: false },
    });
    if (!stillClean) continue;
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
