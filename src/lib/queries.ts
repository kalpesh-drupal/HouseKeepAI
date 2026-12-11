import { prisma } from "./prisma";
import { UserRole, RoomStatus, CleaningStatus, CleaningOutcome, MessageChannel } from "@prisma/client";
import {
  businessDate,
  businessDateFromKey,
  businessDateKey,
  formatBusinessDate,
  formatDuration,
  formatHotelTime,
  periodBusinessRange,
  periodInstantRange,
  type ReportPeriod,
} from "@/lib/business-day";
import { flashStatsFromSnapshot, parseFlashStatsJson } from "@/lib/pms/flash-stats";
import { CLEANING_STAFF_ROLES } from "@/lib/utils";

export async function getDashboardStats(hotelId: string) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const [rooms, flashRow, portalConn] = await Promise.all([
    prisma.room.findMany({ where: { hotelId } }),
    prisma.pmsFlashSnapshot.findFirst({
      where: { hotelId },
      orderBy: { collectedAt: "desc" },
    }),
    prisma.pmsConnection.findFirst({
      where: { hotelId, portalFlashJson: { not: null } },
      orderBy: { portalFlashAt: "desc" },
      select: { portalFlashJson: true, portalFlashAt: true, provider: true },
    }),
  ]);
  const pmsFlash = flashRow
    ? flashStatsFromSnapshot(flashRow)
    : parseFlashStatsJson(portalConn?.portalFlashJson);
  const totalRooms = rooms.length;
  const occupied = rooms.filter(
    (r) =>
      r.guestStatus === "OCCUPIED" ||
      r.guestStatus === "STAYOVER" ||
      r.guestStatus === "DEPARTING" ||
      r.status === RoomStatus.OCCUPIED
  ).length;

  const [
    arrivals,
    departures,
    vacantDirty,
    vacantClean,
    outOfOrder,
    maintenanceTickets,
    inspectionPending,
    rushRooms,
    vipRooms,
    guestRequests,
  ] = await Promise.all([
    prisma.room.count({
      where: { hotelId, arrivalDate: { gte: today, lt: tomorrow } },
    }),
    prisma.room.count({
      where: { hotelId, departureDate: { gte: today, lt: tomorrow } },
    }),
    prisma.room.count({ where: { hotelId, status: RoomStatus.VACANT_DIRTY } }),
    prisma.room.count({ where: { hotelId, status: { in: [RoomStatus.VACANT_CLEAN, RoomStatus.INSPECTED] } } }),
    prisma.room.count({ where: { hotelId, status: RoomStatus.OUT_OF_ORDER } }),
    prisma.maintenanceTicket.count({
      where: { hotelId, status: { not: "COMPLETED" } },
    }),
    prisma.room.count({
      where: {
        hotelId,
        OR: [
          { status: RoomStatus.READY_TO_INSPECT },
          { cleaningStatus: CleaningStatus.NEEDS_INSPECTION },
        ],
      },
    }),
    prisma.room.count({ where: { hotelId, isRush: true } }),
    prisma.room.count({ where: { hotelId, isVip: true, OR: [{ status: RoomStatus.OCCUPIED }, { guestStatus: { in: ["OCCUPIED", "STAYOVER", "ARRIVING"] } }] } }),
    prisma.guestRequest.count({
      where: { hotelId, status: { not: "COMPLETED" } },
    }),
  ]);

  const cleaning = rooms.filter((r) => r.status === RoomStatus.CLEANING).length;
  const readyToInspect = rooms.filter(
    (r) => r.status === RoomStatus.READY_TO_INSPECT || r.cleaningStatus === CleaningStatus.NEEDS_INSPECTION
  ).length;
  const inspected = rooms.filter((r) => r.status === RoomStatus.INSPECTED).length;
  const maintenance = rooms.filter((r) => r.status === RoomStatus.MAINTENANCE).length;

  return {
    occupancy: totalRooms > 0 ? Math.round((occupied / totalRooms) * 100) : 0,
    occupied,
    totalRooms,
    arrivals,
    departures,
    vacantDirty,
    vacantClean,
    outOfOrder,
    maintenanceTickets,
    inspectionPending,
    rushRooms,
    vipRooms,
    guestRequests,
    pmsFlash,
    pmsFlashAt: flashRow?.collectedAt ?? portalConn?.portalFlashAt ?? null,
    pmsFlashProvider: flashRow?.provider ?? portalConn?.provider ?? null,
    charts: {
      cleaningProgress: [
        { name: "Dirty", value: vacantDirty, color: "#ef4444" },
        { name: "Cleaning", value: cleaning, color: "#eab308" },
        { name: "Ready to inspect", value: readyToInspect, color: "#f59e0b" },
        { name: "Clean", value: vacantClean, color: "#22c55e" },
        { name: "Inspected", value: inspected, color: "#3b82f6" },
      ],
      maintenanceStatus: [
        { name: "Open", value: await prisma.maintenanceTicket.count({ where: { hotelId, status: "OPEN" } }), color: "#ef4444" },
        { name: "Assigned", value: await prisma.maintenanceTicket.count({ where: { hotelId, status: "ASSIGNED" } }), color: "#f97316" },
        { name: "Working", value: await prisma.maintenanceTicket.count({ where: { hotelId, status: "WORKING" } }), color: "#eab308" },
        { name: "Waiting Parts", value: await prisma.maintenanceTicket.count({ where: { hotelId, status: "WAITING_PARTS" } }), color: "#8b5cf6" },
        { name: "Completed", value: await prisma.maintenanceTicket.count({ where: { hotelId, status: "COMPLETED" } }), color: "#22c55e" },
      ],
      roomStatus: [
        { name: "Occupied", value: occupied },
        { name: "Dirty", value: vacantDirty },
        { name: "Ready to inspect", value: readyToInspect },
        { name: "Clean", value: vacantClean },
        { name: "Maintenance", value: maintenance },
        { name: "OOO", value: outOfOrder },
        { name: "Out of inventory", value: rooms.filter((r) => r.status === RoomStatus.OUT_OF_INVENTORY).length },
      ],
      avgCleaningTime: await averageCleaningMinutes(hotelId),
      inspectionScore: 92,
    },
  };
}

export async function getRoomsForUser(hotelId: string, userId: string, role: UserRole) {
  const baseInclude = {
    housekeeper: { select: { id: true, name: true } },
    bedHousekeeper: { select: { id: true, name: true } },
    restHousekeeper: { select: { id: true, name: true } },
    inspector: { select: { id: true, name: true } },
    checklistItems: { orderBy: { sortOrder: "asc" as const } },
    guestRequests: { where: { status: { not: "COMPLETED" as const } } },
    maintenanceTickets: { where: { status: { not: "COMPLETED" as const } } },
  };

  if (role === UserRole.HOUSEKEEPER || role === UserRole.INSPECTOR) {
    return prisma.room.findMany({
      where: {
        hotelId,
        OR: [
          { housekeeperId: userId },
          { bedHousekeeperId: userId },
          { restHousekeeperId: userId },
        ],
      },
      include: baseInclude,
      orderBy: [{ priority: "desc" }, { number: "asc" }],
    });
  }

  return prisma.room.findMany({
    where: { hotelId },
    include: baseInclude,
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });
}

export async function getRoomById(roomId: string, hotelId: string) {
  return prisma.room.findFirst({
    where: { id: roomId, hotelId },
    include: {
      housekeeper: { select: { id: true, name: true, email: true } },
      bedHousekeeper: { select: { id: true, name: true } },
      restHousekeeper: { select: { id: true, name: true } },
      inspector: { select: { id: true, name: true, email: true } },
      checklistItems: { orderBy: { sortOrder: "asc" } },
      inspections: {
        include: { items: { orderBy: { sortOrder: "asc" } }, inspector: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: 5,
      },
      maintenanceTickets: { orderBy: { createdAt: "desc" } },
      guestRequests: { orderBy: { createdAt: "desc" } },
      photos: { orderBy: { createdAt: "desc" } },
    },
  });
}

export async function getRoomsReadyToInspect(hotelId: string) {
  return prisma.room.findMany({
    where: {
      hotelId,
      OR: [
        { status: RoomStatus.READY_TO_INSPECT },
        { cleaningStatus: CleaningStatus.NEEDS_INSPECTION },
      ],
    },
    include: { housekeeper: { select: { name: true } } },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });
}

export async function getPendingInspections(hotelId: string) {
  return prisma.inspection.findMany({
    where: { status: "PENDING", room: { hotelId } },
    include: {
      room: true,
      items: { orderBy: { sortOrder: "asc" } },
      inspector: { select: { name: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function getMaintenanceTickets(hotelId: string) {
  return prisma.maintenanceTicket.findMany({
    where: { hotelId },
    include: {
      room: { select: { number: true, floor: true } },
      assignedTo: { select: { name: true } },
    },
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
  });
}

export async function getMessages(hotelId: string, userId: string) {
  return prisma.message.findMany({
    where: {
      hotelId,
      OR: [{ senderId: userId }, { receiverId: userId }, { receiverId: null }],
    },
    include: {
      sender: { select: { name: true, role: true } },
      receiver: { select: { name: true, role: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function getFrontDeskData(hotelId: string) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const [cleanRooms, dirtyRooms, arrivals, departures, rushRooms, guestRequests, maintenanceIssues] = await Promise.all([
    prisma.room.findMany({ where: { hotelId, status: { in: [RoomStatus.VACANT_CLEAN, RoomStatus.INSPECTED] } }, orderBy: { number: "asc" } }),
    prisma.room.findMany({ where: { hotelId, status: RoomStatus.VACANT_DIRTY }, orderBy: { number: "asc" } }),
    prisma.room.findMany({ where: { hotelId, arrivalDate: { gte: today, lt: tomorrow } }, orderBy: { arrivalDate: "asc" } }),
    prisma.room.findMany({ where: { hotelId, departureDate: { gte: today, lt: tomorrow } }, orderBy: { departureDate: "asc" } }),
    prisma.room.findMany({ where: { hotelId, isRush: true }, orderBy: { priority: "desc" } }),
    prisma.guestRequest.findMany({ where: { hotelId, status: { not: "COMPLETED" } }, include: { room: true }, orderBy: { createdAt: "desc" } }),
    prisma.maintenanceTicket.findMany({ where: { hotelId, status: { not: "COMPLETED" } }, include: { room: true }, orderBy: { createdAt: "desc" } }),
  ]);

  return { cleanRooms, dirtyRooms, arrivals, departures, rushRooms, guestRequests, maintenanceIssues };
}

export type RoomDeskNoteRow = {
  id: string;
  roomId: string;
  message: string;
  createdAt: Date;
};

/** Front-desk broadcasts already stored on Message, attached by roomId. */
export async function getRoomDeskNotes(hotelId: string, roomIds?: string[]): Promise<RoomDeskNoteRow[]> {
  if (roomIds && roomIds.length === 0) return [];
  const rows = await prisma.message.findMany({
    where: {
      hotelId,
      channel: MessageChannel.FRONT_DESK_HOUSEKEEPING,
      roomId: roomIds ? { in: roomIds } : { not: null },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, roomId: true, content: true, createdAt: true },
  });
  return rows.flatMap((row) =>
    row.roomId ? [{ id: row.id, roomId: row.roomId, message: row.content, createdAt: row.createdAt }] : []
  );
}

export type LatestRoomDeskNote = RoomDeskNoteRow & { roomNumber: string };

/** Newest front-desk message on each room, with the room number for the housekeeper. */
export async function getLatestRoomDeskNotes(hotelId: string): Promise<LatestRoomDeskNote[]> {
  const notes = await getRoomDeskNotes(hotelId);
  const latest: RoomDeskNoteRow[] = [];
  const seen = new Set<string>();
  for (const note of notes) {
    if (seen.has(note.roomId)) continue;
    seen.add(note.roomId);
    latest.push(note);
  }
  if (latest.length === 0) return [];
  const rooms = await prisma.room.findMany({
    where: { hotelId, id: { in: latest.map((note) => note.roomId) } },
    select: { id: true, number: true },
  });
  const numbers = new Map(rooms.map((room) => [room.id, room.number]));
  return latest.flatMap((note) => {
    const roomNumber = numbers.get(note.roomId);
    return roomNumber ? [{ ...note, roomNumber }] : [];
  });
}

export async function getInventory(hotelId: string) {
  return prisma.inventoryItem.findMany({
    where: { hotelId },
    orderBy: { category: "asc" },
  });
}

export async function getLaundryBatches(hotelId: string) {
  return prisma.laundryBatch.findMany({
    where: { hotelId },
    orderBy: [{ status: "asc" }, { itemType: "asc" }],
  });
}

export async function getLostFoundItems(hotelId: string, filters?: { q?: string; room?: string; status?: string }) {
  return prisma.lostFoundItem.findMany({
    where: {
      hotelId,
      ...(filters?.status ? { status: filters.status as "STORED" | "CLAIMED" | "DISPOSED" } : {}),
      ...(filters?.room ? { roomNumber: { contains: filters.room } } : {}),
      ...(filters?.q
        ? {
            OR: [
              { description: { contains: filters.q } },
              { guestName: { contains: filters.q } },
              { roomNumber: { contains: filters.q } },
              { storageBin: { contains: filters.q } },
            ],
          }
        : {}),
    },
    include: { foundBy: { select: { name: true } } },
    orderBy: { foundAt: "desc" },
  });
}

export async function getGuestRequests(hotelId: string) {
  return prisma.guestRequest.findMany({
    where: { hotelId },
    include: {
      room: { select: { id: true, number: true, floor: true } },
      assignedTo: { select: { name: true } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
}

const FINISHED_OUTCOMES = [CleaningOutcome.CLEAN, CleaningOutcome.READY_TO_INSPECT] as const;

async function averageCleaningMinutes(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const sessions = await prisma.cleaningSession.findMany({
    where: {
      hotelId,
      businessDate: businessDate(new Date(), hotel?.timezone),
      outcome: { in: [...FINISHED_OUTCOMES] },
      durationSeconds: { not: null },
    },
    select: { durationSeconds: true },
  });
  if (!sessions.length) return 0;
  const total = sessions.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
  return Math.round(total / sessions.length / 60);
}

function reportPeriod(value?: string): ReportPeriod {
  if (value === "month" || value === "monthly") return "month";
  if (value === "year" || value === "yearly") return "year";
  return "day";
}

export async function getReportData(
  hotelId: string,
  options: { period?: string; date?: string; employeeId?: string } = {}
) {
  const period = reportPeriod(options.period);
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const openDate = businessDate(new Date(), hotel?.timezone);
  const anchor = (options.date ? businessDateFromKey(options.date) : null) ?? openDate;
  const { from, to } = periodBusinessRange(anchor, period);
  const { start, end } = periodInstantRange(anchor, period, hotel?.timezone);
  const employeeId = options.employeeId || "";
  const openKey = businessDateKey(openDate);
  const openInPeriod = businessDateKey(from) <= openKey && openKey < businessDateKey(to);

  const [
    employees,
    snapshots,
    sessions,
    publicSnapshots,
    publicSessions,
    inspections,
    tickets,
    guestRequests,
    inventory,
    lostFound,
    laundry,
    liveRooms,
    livePublicAreas,
  ] = await Promise.all([
      prisma.user.findMany({
        where: {
          hotelId,
          active: true,
          role: { in: CLEANING_STAFF_ROLES },
        },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      prisma.roomDaySnapshot.findMany({
        where: {
          hotelId,
          businessDate: { gte: from, lt: to },
        },
        orderBy: [{ businessDate: "asc" }, { roomNumber: "asc" }],
      }),
      prisma.cleaningSession.findMany({
        where: {
          hotelId,
          businessDate: { gte: from, lt: to },
        },
      }),
      prisma.publicAreaDaySnapshot.findMany({
        where: {
          hotelId,
          businessDate: { gte: from, lt: to },
        },
        orderBy: [{ businessDate: "asc" }, { name: "asc" }],
      }),
      prisma.publicAreaCleaningSession.findMany({
        where: {
          hotelId,
          businessDate: { gte: from, lt: to },
        },
      }),
      prisma.inspection.findMany({
        where: {
          room: { hotelId },
          createdAt: { gte: start, lt: end },
          ...(employeeId ? { inspectorId: employeeId } : {}),
        },
      }),
      prisma.maintenanceTicket.findMany({
        where: {
          hotelId,
          createdAt: { gte: start, lt: end },
          ...(employeeId ? { createdById: employeeId } : {}),
        },
      }),
      prisma.guestRequest.findMany({
        where: {
          hotelId,
          createdAt: { gte: start, lt: end },
          ...(employeeId ? { assignedToId: employeeId } : {}),
        },
      }),
      prisma.inventoryItem.findMany({ where: { hotelId } }),
      prisma.lostFoundItem.findMany({
        where: {
          hotelId,
          createdAt: { gte: start, lt: end },
          ...(employeeId ? { foundById: employeeId } : {}),
        },
      }),
      prisma.laundryBatch.findMany({
        where: { hotelId, updatedAt: { gte: start, lt: end } },
      }),
      prisma.room.findMany({
        where: { hotelId },
        include: { housekeeper: { select: { name: true } } },
        orderBy: { number: "asc" },
      }),
      prisma.publicArea.findMany({
        where: { hotelId, active: true },
        include: { housekeeper: { select: { name: true } } },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
    ]);

  // Finished cleaning sessions are the source of truth for "who cleaned" that day.
  // Team rooms can have beds + rest sessions — credit both in the display name.
  const roomCleanerByDay = new Map<
    string,
    {
      housekeeperId: string | null;
      housekeeperName: string | null;
      housekeeperIds: string[];
      finishedAt: number;
    }
  >();
  for (const session of sessions) {
    if (
      !session.outcome ||
      !FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number])
    ) {
      continue;
    }
    const key = `${businessDateKey(session.businessDate)}:${session.roomNumber}`;
    const finishedAt = session.finishedAt?.getTime() ?? session.startedAt.getTime();
    const roleTag =
      session.taskRole === "BEDS"
        ? "beds"
        : session.taskRole === "REST"
          ? "rest"
          : null;
    const name = session.housekeeperName
      ? roleTag
        ? `${session.housekeeperName} (${roleTag})`
        : session.housekeeperName
      : null;
    const existing = roomCleanerByDay.get(key);
    if (!existing) {
      roomCleanerByDay.set(key, {
        housekeeperId: session.housekeeperId,
        housekeeperName: name,
        housekeeperIds: session.housekeeperId ? [session.housekeeperId] : [],
        finishedAt,
      });
      continue;
    }
    if (session.housekeeperId && !existing.housekeeperIds.includes(session.housekeeperId)) {
      existing.housekeeperIds.push(session.housekeeperId);
    }
    if (name && existing.housekeeperName && !existing.housekeeperName.includes(name)) {
      existing.housekeeperName = `${existing.housekeeperName}, ${name}`;
    } else if (name && !existing.housekeeperName) {
      existing.housekeeperName = name;
    }
    if (finishedAt >= existing.finishedAt) {
      existing.finishedAt = finishedAt;
      existing.housekeeperId = session.housekeeperId ?? existing.housekeeperId;
    }
  }
  const publicCleanerByDay = new Map<
    string,
    { housekeeperId: string | null; housekeeperName: string | null; finishedAt: number }
  >();
  for (const session of publicSessions) {
    if (session.outcome !== CleaningOutcome.CLEAN) continue;
    const key = `${businessDateKey(session.businessDate)}:${session.name}`;
    const finishedAt = session.finishedAt?.getTime() ?? session.startedAt.getTime();
    const existing = publicCleanerByDay.get(key);
    if (!existing || finishedAt >= existing.finishedAt) {
      publicCleanerByDay.set(key, {
        housekeeperId: session.housekeeperId,
        housekeeperName: session.housekeeperName,
        finishedAt,
      });
    }
  }

  const savedOpen = snapshots.some((row) => businessDateKey(row.businessDate) === openKey);
  let roomRecords = snapshots.map((row) => {
    const date = businessDateKey(row.businessDate);
    const cleaner = roomCleanerByDay.get(`${date}:${row.roomNumber}`);
    return {
      date,
      roomNumber: row.roomNumber,
      status: row.status,
      guestStatus: row.guestStatus,
      housekeeperId: cleaner?.housekeeperId ?? row.housekeeperId,
      housekeeperName: cleaner?.housekeeperName ?? row.housekeeperName,
      doNotDisturb: row.doNotDisturb,
      notes: row.frontDeskNotes,
      saved: true,
      kind: "room" as const,
    };
  });
  if (openInPeriod && !savedOpen) {
    for (const room of liveRooms) {
      const cleaner = roomCleanerByDay.get(`${openKey}:${room.number}`);
      roomRecords.push({
        date: openKey,
        roomNumber: room.number,
        status: room.status,
        guestStatus: room.guestStatus,
        housekeeperId: cleaner?.housekeeperId ?? room.housekeeperId,
        housekeeperName: cleaner?.housekeeperName ?? room.housekeeper?.name ?? null,
        doNotDisturb: room.doNotDisturb,
        notes: room.frontDeskNotes,
        saved: false,
        kind: "room" as const,
      });
    }
  }
  if (employeeId) {
    roomRecords = roomRecords.filter((row) => {
      const cleaner = roomCleanerByDay.get(`${row.date}:${row.roomNumber}`);
      if (cleaner?.housekeeperIds?.includes(employeeId)) return true;
      return row.housekeeperId === employeeId;
    });
  }

  const savedPublicOpen = publicSnapshots.some((row) => businessDateKey(row.businessDate) === openKey);
  let publicAreaRecords = publicSnapshots.map((row) => {
    const date = businessDateKey(row.businessDate);
    const cleaner = publicCleanerByDay.get(`${date}:${row.name}`);
    return {
      date,
      name: row.name,
      kind: row.kind,
      status: row.status,
      housekeeperId: cleaner?.housekeeperId ?? row.housekeeperId,
      housekeeperName: cleaner?.housekeeperName ?? row.housekeeperName,
      notes: row.notes,
      saved: true,
    };
  });
  if (openInPeriod && !savedPublicOpen) {
    for (const area of livePublicAreas) {
      const cleaner = publicCleanerByDay.get(`${openKey}:${area.name}`);
      publicAreaRecords.push({
        date: openKey,
        name: area.name,
        kind: area.kind,
        status: area.status,
        housekeeperId: cleaner?.housekeeperId ?? area.housekeeperId,
        housekeeperName: cleaner?.housekeeperName ?? area.housekeeper?.name ?? null,
        notes: area.notes,
        saved: false,
      });
    }
  }
  if (employeeId) {
    publicAreaRecords = publicAreaRecords.filter((row) => row.housekeeperId === employeeId);
  }

  const statusCounts = new Map<string, number>();
  for (const room of roomRecords) {
    statusCounts.set(room.status, (statusCounts.get(room.status) ?? 0) + 1);
  }

  const employeeStats = new Map<
    string,
    { id: string; name: string; rooms: number; totalSeconds: number; unfinished: number }
  >();
  const ensureEmployee = (id: string, name: string) => {
    const existing = employeeStats.get(id);
    if (existing) {
      if (existing.name === "Unassigned" && name) existing.name = name;
      return existing;
    }
    const created = { id, name: name || "Unassigned", rooms: 0, totalSeconds: 0, unfinished: 0 };
    employeeStats.set(id, created);
    return created;
  };
  for (const employee of employees) {
    if (employeeId && employee.id !== employeeId) continue;
    ensureEmployee(employee.id, employee.name);
  }
  for (const session of [...sessions, ...publicSessions]) {
    if (employeeId && session.housekeeperId !== employeeId) continue;
    const row = ensureEmployee(session.housekeeperId || "unassigned", session.housekeeperName || "Unassigned");
    if (session.outcome === CleaningOutcome.UNFINISHED) row.unfinished += 1;
    if (
      session.outcome &&
      FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
      session.durationSeconds != null
    ) {
      row.rooms += 1;
      row.totalSeconds += session.durationSeconds;
    }
  }

  const finished = [...sessions, ...publicSessions].filter(
    (session) =>
      (!employeeId || session.housekeeperId === employeeId) &&
      session.outcome &&
      FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
      session.durationSeconds != null
  );
  const totalSeconds = finished.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
  const scored = inspections.filter((inspection) => inspection.score != null);

  const outcomeLabel = (outcome: CleaningOutcome | null) => {
    if (outcome === CleaningOutcome.CLEAN) return "Marked clean";
    if (outcome === CleaningOutcome.READY_TO_INSPECT) return "Ready to inspect";
    if (outcome === CleaningOutcome.UNFINISHED) return "Unfinished";
    if (outcome === CleaningOutcome.RESTARTED) return "Restarted";
    return "In progress";
  };

  const zone = hotel?.timezone;
  const taskRoleSuffix = (role: string | null | undefined) => {
    if (role === "BEDS") return " · Beds";
    if (role === "REST") return " · Rest";
    return "";
  };

  const cleaningTimingRows = [
    ...sessions.map((session) => ({
      kind: "room" as const,
      label: session.roomNumber,
      date: businessDateKey(session.businessDate),
      housekeeperId: session.housekeeperId,
      housekeeperName: `${session.housekeeperName || "Unassigned"}${taskRoleSuffix(session.taskRole)}`,
      startedAt: session.startedAt,
      finishedAt: session.finishedAt,
      startedLabel: formatHotelTime(session.startedAt, zone),
      finishedLabel: formatHotelTime(session.finishedAt, zone),
      outcome: session.outcome,
      outcomeLabel: outcomeLabel(session.outcome),
      durationSeconds: session.durationSeconds,
      durationLabel:
        session.durationSeconds != null ? formatDuration(session.durationSeconds) : "—",
    })),
    ...publicSessions.map((session) => ({
      kind: "public" as const,
      label: session.name,
      date: businessDateKey(session.businessDate),
      housekeeperId: session.housekeeperId,
      housekeeperName: session.housekeeperName || "Unassigned",
      startedAt: session.startedAt,
      finishedAt: session.finishedAt,
      startedLabel: formatHotelTime(session.startedAt, zone),
      finishedLabel: formatHotelTime(session.finishedAt, zone),
      outcome: session.outcome,
      outcomeLabel: outcomeLabel(session.outcome),
      durationSeconds: session.durationSeconds,
      durationLabel:
        session.durationSeconds != null ? formatDuration(session.durationSeconds) : "—",
    })),
  ]
    .filter((row) => !employeeId || row.housekeeperId === employeeId)
    .filter((row) => row.outcome !== CleaningOutcome.RESTARTED)
    .sort((a, b) => {
      const byName = a.housekeeperName.localeCompare(b.housekeeperName);
      if (byName) return byName;
      return a.startedAt.getTime() - b.startedAt.getTime();
    });

  return {
    period,
    date: businessDateKey(anchor),
    label: formatBusinessDate(anchor, period),
    openDate: openKey,
    dayIsOpen: period === "day" && businessDateKey(anchor) === openKey && !savedOpen,
    employees,
    employeeId,
    statusCounts: [...statusCounts.entries()].map(([status, count]) => ({ status, count })),
    roomCount: roomRecords.length,
    roomRows: period === "day" ? roomRecords : [],
    publicAreaRows: period === "day" ? publicAreaRecords : [],
    cleaningTimingRows,
    employeeRows: [...employeeStats.values()]
      .map((row) => ({
        ...row,
        avgMinutes: row.rooms ? Math.round(row.totalSeconds / row.rooms / 60) : 0,
        totalMinutes: Math.round(row.totalSeconds / 60),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    avgCleaningTime: finished.length ? Math.round(totalSeconds / finished.length / 60) : 0,
    cleansFinished: finished.length,
    inspectionScores: {
      approved: inspections.filter((inspection) => inspection.status === "APPROVED").length,
      rejected: inspections.filter((inspection) => inspection.status === "REJECTED").length,
      pending: inspections.filter((inspection) => inspection.status === "PENDING").length,
      avgScore: scored.length
        ? Math.round(scored.reduce((sum, inspection) => sum + (inspection.score ?? 0), 0) / scored.length)
        : 0,
    },
    maintenance: {
      open: tickets.filter((ticket) => ticket.status !== "COMPLETED").length,
      completed: tickets.filter((ticket) => ticket.status === "COMPLETED").length,
    },
    inventoryUsage: inventory.map((item) => ({
      category: item.category,
      quantity: item.quantity,
    })),
    guestRequests: {
      open: guestRequests.filter((request) => request.status === "OPEN").length,
      assigned: guestRequests.filter((request) => request.status === "ASSIGNED").length,
      completed: guestRequests.filter((request) => request.status === "COMPLETED").length,
    },
    lostFound: {
      stored: lostFound.filter((item) => item.status === "STORED").length,
      claimed: lostFound.filter((item) => item.status === "CLAIMED").length,
      disposed: lostFound.filter((item) => item.status === "DISPOSED").length,
    },
    laundry: laundry.map((batch) => ({
      itemType: batch.itemType,
      status: batch.status,
      quantity: batch.quantity,
    })),
    roomTurnaround: roomRecords.filter((room) => room.status === RoomStatus.VACANT_DIRTY || room.status === RoomStatus.CLEANING)
      .length,
  };
}

export async function getHotelUsers(hotelId: string) {
  return prisma.user.findMany({
    where: { hotelId },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  });
}
