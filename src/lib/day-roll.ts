import { CleaningOutcome, PublicAreaStatus, RoomStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate, businessDateKey, isBeforeBusinessDate } from "@/lib/business-day";

export async function rollHotelDay(hotelId: string, now = new Date()) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { id: true, timezone: true, businessDate: true },
  });
  if (!hotel) return { rolled: false as const };

  const current = businessDate(now, hotel.timezone);
  if (!hotel.businessDate) {
    await prisma.hotel.update({
      where: { id: hotelId },
      data: { businessDate: current },
    });
    return { rolled: false as const, opened: true, businessDate: businessDateKey(current) };
  }

  if (!isBeforeBusinessDate(hotel.businessDate, current)) {
    return { rolled: false as const, businessDate: businessDateKey(current) };
  }

  const closing = hotel.businessDate;
  const [rooms, publicAreas, finishedRoomSessions, finishedPublicSessions] = await Promise.all([
    prisma.room.findMany({
      where: { hotelId },
      include: { housekeeper: { select: { name: true } } },
    }),
    prisma.publicArea.findMany({
      where: { hotelId, active: true },
      include: { housekeeper: { select: { name: true } } },
    }),
    prisma.cleaningSession.findMany({
      where: {
        hotelId,
        businessDate: closing,
        outcome: { in: [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] },
      },
      orderBy: { finishedAt: "desc" },
      select: { roomId: true, housekeeperId: true, housekeeperName: true },
    }),
    prisma.publicAreaCleaningSession.findMany({
      where: {
        hotelId,
        businessDate: closing,
        outcome: { in: [CleaningOutcome.CLEAN] },
      },
      orderBy: { finishedAt: "desc" },
      select: { publicAreaId: true, housekeeperId: true, housekeeperName: true },
    }),
  ]);

  const cleanerByRoomId = new Map<string, { housekeeperId: string | null; housekeeperName: string | null }>();
  for (const session of finishedRoomSessions) {
    if (!cleanerByRoomId.has(session.roomId)) {
      cleanerByRoomId.set(session.roomId, {
        housekeeperId: session.housekeeperId,
        housekeeperName: session.housekeeperName,
      });
    }
  }
  const cleanerByPublicAreaId = new Map<
    string,
    { housekeeperId: string | null; housekeeperName: string | null }
  >();
  for (const session of finishedPublicSessions) {
    if (!cleanerByPublicAreaId.has(session.publicAreaId)) {
      cleanerByPublicAreaId.set(session.publicAreaId, {
        housekeeperId: session.housekeeperId,
        housekeeperName: session.housekeeperName,
      });
    }
  }

  for (const room of rooms) {
    const cleaner = cleanerByRoomId.get(room.id);
    const housekeeperId = cleaner?.housekeeperId ?? room.housekeeperId;
    const housekeeperName = cleaner?.housekeeperName ?? room.housekeeper?.name ?? null;
    await prisma.roomDaySnapshot.upsert({
      where: { roomId_businessDate: { roomId: room.id, businessDate: closing } },
      create: {
        hotelId,
        roomId: room.id,
        roomNumber: room.number,
        businessDate: closing,
        status: room.status,
        guestStatus: room.guestStatus,
        cleaningStatus: room.cleaningStatus,
        housekeeperId,
        housekeeperName,
        doNotDisturb: room.doNotDisturb,
        isRush: room.isRush,
        isVip: room.isVip,
        arrivalDate: room.arrivalDate,
        departureDate: room.departureDate,
        frontDeskNotes: room.frontDeskNotes,
      },
      update: {
        roomNumber: room.number,
        status: room.status,
        guestStatus: room.guestStatus,
        cleaningStatus: room.cleaningStatus,
        housekeeperId,
        housekeeperName,
        doNotDisturb: room.doNotDisturb,
        isRush: room.isRush,
        isVip: room.isVip,
        arrivalDate: room.arrivalDate,
        departureDate: room.departureDate,
        frontDeskNotes: room.frontDeskNotes,
      },
    });
  }

  const openSessions = await prisma.cleaningSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lt: current } },
  });
  const stillCleaning = new Set(
    rooms.filter((room) => room.status === RoomStatus.CLEANING).map((room) => room.id)
  );

  for (const session of openSessions) {
    const durationSeconds = Math.max(0, Math.round((now.getTime() - session.startedAt.getTime()) / 1000));
    const closed = await prisma.cleaningSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: { finishedAt: now, durationSeconds, outcome: CleaningOutcome.UNFINISHED },
    });
    if (closed.count !== 1 || !stillCleaning.has(session.roomId)) continue;
    const room = rooms.find((item) => item.id === session.roomId);
    if (!room) continue;
    await prisma.cleaningSession.create({
      data: {
        hotelId,
        roomId: room.id,
        roomNumber: room.number,
        housekeeperId: session.housekeeperId ?? room.housekeeperId,
        housekeeperName: session.housekeeperName ?? room.housekeeper?.name ?? null,
        taskRole: session.taskRole,
        businessDate: current,
        startedAt: now,
      },
    });
    await prisma.room.update({
      where: { id: room.id },
      data: { cleaningStartedAt: now },
    });
  }

  for (const area of publicAreas) {
    const cleaner = cleanerByPublicAreaId.get(area.id);
    const housekeeperId = cleaner?.housekeeperId ?? area.housekeeperId;
    const housekeeperName = cleaner?.housekeeperName ?? area.housekeeper?.name ?? null;
    await prisma.publicAreaDaySnapshot.upsert({
      where: { publicAreaId_businessDate: { publicAreaId: area.id, businessDate: closing } },
      create: {
        hotelId,
        publicAreaId: area.id,
        name: area.name,
        kind: area.kind,
        businessDate: closing,
        status: area.status,
        housekeeperId,
        housekeeperName,
        notes: area.notes,
      },
      update: {
        name: area.name,
        kind: area.kind,
        status: area.status,
        housekeeperId,
        housekeeperName,
        notes: area.notes,
      },
    });
  }

  const openPublicSessions = await prisma.publicAreaCleaningSession.findMany({
    where: { hotelId, finishedAt: null, businessDate: { lt: current } },
  });
  const stillCleaningPublic = new Set(
    publicAreas.filter((area) => area.status === PublicAreaStatus.CLEANING).map((area) => area.id)
  );
  for (const session of openPublicSessions) {
    const durationSeconds = Math.max(0, Math.round((now.getTime() - session.startedAt.getTime()) / 1000));
    const closed = await prisma.publicAreaCleaningSession.updateMany({
      where: { id: session.id, finishedAt: null },
      data: { finishedAt: now, durationSeconds, outcome: CleaningOutcome.UNFINISHED },
    });
    if (closed.count !== 1 || !stillCleaningPublic.has(session.publicAreaId)) continue;
    const area = publicAreas.find((item) => item.id === session.publicAreaId);
    if (!area) continue;
    await prisma.publicAreaCleaningSession.create({
      data: {
        hotelId,
        publicAreaId: area.id,
        name: area.name,
        housekeeperId: area.housekeeperId,
        housekeeperName: area.housekeeper?.name ?? session.housekeeperName,
        businessDate: current,
        startedAt: now,
      },
    });
    await prisma.publicArea.update({
      where: { id: area.id },
      data: { cleaningStartedAt: now },
    });
  }

  // A clean held for checkout expires with the business day. Do not send it to PMS tomorrow.
  await prisma.room.updateMany({
    where: { hotelId, pmsCleanDeferred: true },
    data: { pmsCleanDeferred: false },
  });

  // Night audit: clear every housekeeper assignment so morning starts with a fresh list.
  // Day snapshots above still keep who was assigned when the day closed.
  const cleared = await prisma.room.updateMany({
    where: {
      hotelId,
      OR: [
        { housekeeperId: { not: null } },
        { bedHousekeeperId: { not: null } },
        { restHousekeeperId: { not: null } },
        { bathHousekeeperId: { not: null } },
      ],
    },
    data: {
      housekeeperId: null,
      bedHousekeeperId: null,
      restHousekeeperId: null,
      bathHousekeeperId: null,
      bedsCompletedAt: null,
      restCompletedAt: null,
      bathCompletedAt: null,
      isRush: false,
      priority: 0,
    },
  });
  const clearedPublic = await prisma.publicArea.updateMany({
    where: { hotelId, housekeeperId: { not: null } },
    data: { housekeeperId: null, priority: 0 },
  });
  const clearedAssignments = cleared.count + clearedPublic.count;

  await prisma.hotel.update({
    where: { id: hotelId },
    data: { businessDate: current },
  });

  return {
    rolled: true as const,
    closed: businessDateKey(closing),
    businessDate: businessDateKey(current),
    rooms: rooms.length,
    publicAreas: publicAreas.length,
    clearedAssignments,
  };
}

export async function rollAllHotels(now = new Date()) {
  const hotels = await prisma.hotel.findMany({ select: { id: true, name: true } });
  const results = [];
  for (const hotel of hotels) {
    try {
      results.push({ hotelId: hotel.id, name: hotel.name, ...(await rollHotelDay(hotel.id, now)) });
    } catch (error) {
      results.push({
        hotelId: hotel.id,
        name: hotel.name,
        rolled: false as const,
        error: error instanceof Error ? error.message : "Day roll failed",
      });
    }
  }
  return results;
}
