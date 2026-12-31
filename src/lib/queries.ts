import { prisma } from "./prisma";
import { UserRole, RoomStatus, CleaningStatus, CleaningOutcome, GuestStayStatus, MessageChannel } from "@prisma/client";
import { GUEST_STAY_CONFIG, ROOM_STATUS_CONFIG } from "@/lib/utils";
import {
  businessDate,
  businessDateFromKey,
  businessDateKey,
  formatBusinessDate,
  formatDuration,
  formatHotelTime,
  formatRoomSearchPeriod,
  periodBusinessRange,
  periodInstantRange,
  roomSearchBusinessRange,
  type ReportPeriod,
  type RoomSearchPeriod,
} from "@/lib/business-day";
import { flashStatsFromSnapshot, parseFlashStatsJson } from "@/lib/pms/flash-stats";
import { CLEANING_STAFF_ROLES } from "@/lib/utils";
import {
  averageTimedCleaningMinutes,
  creditUnfinishedTeamParts,
  isInspectionClose,
  roomCleanCompletions,
} from "@/lib/cleaning-report";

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
    bathHousekeeper: { select: { id: true, name: true } },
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
          { bathHousekeeperId: userId },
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
      bathHousekeeper: { select: { id: true, name: true } },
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

function formatPartDuration(
  sessions: Array<{ taskRole: string; durationSeconds: number | null }>,
  taskRole: string
) {
  const seconds = sessions
    .filter((session) => session.taskRole === taskRole)
    .reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
  return seconds ? formatDuration(seconds) : "—";
}

async function averageCleaningMinutes(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const sessions = await prisma.cleaningSession.findMany({
    where: {
      hotelId,
      businessDate: businessDate(new Date(), hotel?.timezone),
    },
  });
  return averageTimedCleaningMinutes(roomCleanCompletions(sessions));
}

function assignedHousekeeperLabel(names: string[] | undefined) {
  if (!names?.length) return null;
  return names.join(" → ");
}

function assignmentStatusLabel(
  assigned: { status: RoomStatus; guestStatus: GuestStayStatus } | undefined,
  started: { status: RoomStatus | null; guestStatus: GuestStayStatus | null } | undefined,
  fallbackStatus: RoomStatus | null,
  fallbackGuest: GuestStayStatus | null
) {
  const status = assigned?.status ?? started?.status ?? null;
  const guest = assigned?.guestStatus ?? started?.guestStatus ?? fallbackGuest;
  const stay = guest ? GUEST_STAY_CONFIG[guest]?.label ?? guest : null;
  const conditionSource = status ?? (
    fallbackStatus === RoomStatus.VACANT_DIRTY ? fallbackStatus : null
  );
  const condition =
    conditionSource === RoomStatus.VACANT_DIRTY
      ? "Vacant dirty"
      : conditionSource
        ? ROOM_STATUS_CONFIG[conditionSource]?.label ?? conditionSource
        : null;
  if (stay && condition) return `${stay} · ${condition}`;
  return stay || condition || null;
}

function reportPeriod(value?: string): ReportPeriod {
  if (value === "month" || value === "monthly") return "month";
  if (value === "year" || value === "yearly") return "year";
  return "day";
}

function roomSearchPeriod(value?: string): RoomSearchPeriod {
  if (value === "year" || value === "yearly") return "year";
  if (value === "week" || value === "7days" || value === "7") return "week";
  return "month";
}

function normalizeRoomSearch(value?: string) {
  return (value || "").trim().replace(/^room\s+/i, "");
}

function assignmentMaps(
  assignmentEvents: {
    businessDate: Date;
    roomNumber: string;
    action: string;
    fromHousekeeperId: string | null;
    fromHousekeeperName: string | null;
    toHousekeeperId: string | null;
    toHousekeeperName: string | null;
    roomStatus: RoomStatus;
    guestStatus: GuestStayStatus;
  }[],
  sessions: {
    businessDate: Date;
    roomNumber: string;
    assignedStatus: RoomStatus | null;
    assignedGuestStatus: GuestStayStatus | null;
  }[]
) {
  const assignmentByDay = new Map<
    string,
    {
      status: RoomStatus;
      guestStatus: GuestStayStatus;
      names: string[];
      housekeeperIds: string[];
    }
  >();
  for (const event of assignmentEvents) {
    const key = `${businessDateKey(event.businessDate)}:${event.roomNumber}`;
    const existing = assignmentByDay.get(key);
    const nextName = event.toHousekeeperName || (event.action === "UNASSIGNED" ? "Unassigned" : null);
    if (!existing) {
      const names = [event.fromHousekeeperName, nextName].filter((name): name is string => Boolean(name));
      assignmentByDay.set(key, {
        status: event.roomStatus,
        guestStatus: event.guestStatus,
        names: names.filter((name, index) => names.indexOf(name) === index),
        housekeeperIds: [event.fromHousekeeperId, event.toHousekeeperId].filter(
          (id): id is string => Boolean(id)
        ),
      });
      continue;
    }
    if (nextName && existing.names[existing.names.length - 1] !== nextName) {
      existing.names.push(nextName);
    }
    if (event.toHousekeeperId && !existing.housekeeperIds.includes(event.toHousekeeperId)) {
      existing.housekeeperIds.push(event.toHousekeeperId);
    }
    if (event.fromHousekeeperId && !existing.housekeeperIds.includes(event.fromHousekeeperId)) {
      existing.housekeeperIds.push(event.fromHousekeeperId);
    }
  }

  const sessionStartByDay = new Map<string, { status: RoomStatus | null; guestStatus: GuestStayStatus | null }>();
  for (const session of sessions) {
    const key = `${businessDateKey(session.businessDate)}:${session.roomNumber}`;
    if (sessionStartByDay.has(key)) continue;
    if (session.assignedStatus || session.assignedGuestStatus) {
      sessionStartByDay.set(key, {
        status: session.assignedStatus,
        guestStatus: session.assignedGuestStatus,
      });
    }
  }

  return { assignmentByDay, sessionStartByDay };
}

export async function getRoomCleanHistory(
  hotelId: string,
  options: { room?: string; period?: string; date?: string } = {}
) {
  const roomNumber = normalizeRoomSearch(options.room);
  const period = roomSearchPeriod(options.period);
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const openDate = businessDate(new Date(), hotel?.timezone);
  const anchor = (options.date ? businessDateFromKey(options.date) : null) ?? openDate;
  const { from, to } = roomSearchBusinessRange(anchor, period);
  const label = formatRoomSearchPeriod(anchor, period);

  if (!roomNumber) {
    return {
      roomNumber: "",
      found: false,
      period,
      date: businessDateKey(anchor),
      label,
      cleanCount: 0,
      rows: [] as {
        date: string;
        assignmentStatusLabel: string | null;
        assignedLabel: string | null;
        cleanedBy: string;
        startedLabel: string;
        finishedLabel: string;
        outcomeLabel: string;
        durationLabel: string;
        bedsDurationLabel: string;
        restDurationLabel: string;
        bathDurationLabel: string;
        totalDurationLabel: string;
      }[],
    };
  }

  const room = await prisma.room.findFirst({
    where: { hotelId, number: roomNumber },
    select: { number: true, status: true, guestStatus: true, housekeeper: { select: { name: true } } },
  });
  if (!room) {
    return {
      roomNumber,
      found: false,
      period,
      date: businessDateKey(anchor),
      label,
      cleanCount: 0,
      rows: [],
    };
  }

  const [sessions, assignmentEvents, snapshots] = await Promise.all([
    prisma.cleaningSession.findMany({
      where: {
        hotelId,
        roomNumber: room.number,
        businessDate: { gte: from, lt: to },
      },
      orderBy: [{ startedAt: "asc" }],
    }),
    prisma.roomAssignmentEvent.findMany({
      where: {
        hotelId,
        roomNumber: room.number,
        businessDate: { gte: from, lt: to },
      },
      orderBy: [{ createdAt: "asc" }],
    }),
    prisma.roomDaySnapshot.findMany({
      where: {
        hotelId,
        roomNumber: room.number,
        businessDate: { gte: from, lt: to },
      },
    }),
  ]);

  const { assignmentByDay, sessionStartByDay } = assignmentMaps(assignmentEvents, sessions);
  const snapshotByDay = new Map(snapshots.map((row) => [businessDateKey(row.businessDate), row]));
  const openKey = businessDateKey(openDate);
  const zone = hotel?.timezone;

  const completions = roomCleanCompletions(sessions);

  const rows = completions
    .map((completion) => {
      const group = completion.sessions;
      const partSessions = group.filter((session) => session.taskRole !== "TOTAL");
      const first = partSessions[0] ?? group[0];
      const date = businessDateKey(first.businessDate);
      const snapshot = snapshotByDay.get(date);
      const liveFallback = date === openKey;
      const names = (partSessions.length ? partSessions : group)
        .map((session) => {
          const role =
            session.taskRole === "BEDS"
              ? " (beds)"
              : session.taskRole === "REST"
                ? " (rest)"
                : session.taskRole === "BATH"
                  ? " (bath)"
                  : "";
          return `${session.housekeeperName || "Unassigned"}${role}`;
        })
        .filter((name, index, list) => list.indexOf(name) === index);
      const startedAt = completion.startedAt;
      const finishedAt = completion.finishedAt;
      const durationSeconds = completion.durationSeconds;
      const outcome =
        completion.outcome === "READY_TO_INSPECT"
          ? CleaningOutcome.READY_TO_INSPECT
          : CleaningOutcome.CLEAN;
      return {
        date,
        startedAt,
        assignmentStatusLabel: assignmentStatusLabel(
          assignmentByDay.get(`${date}:${room.number}`),
          first.assignedStatus || first.assignedGuestStatus
            ? { status: first.assignedStatus, guestStatus: first.assignedGuestStatus }
            : sessionStartByDay.get(`${date}:${room.number}`),
          liveFallback && room.status === RoomStatus.VACANT_DIRTY ? room.status : null,
          snapshot?.guestStatus ?? (liveFallback ? room.guestStatus : null)
        ),
        assignedLabel:
          assignedHousekeeperLabel(assignmentByDay.get(`${date}:${room.number}`)?.names) ??
          names.join(", "),
        cleanedBy: names.join(", ") || "Unassigned",
        startedLabel: formatHotelTime(startedAt, zone),
        finishedLabel: formatHotelTime(finishedAt, zone),
        outcomeLabel: outcome === CleaningOutcome.READY_TO_INSPECT ? "Ready to inspect" : "Marked clean",
        durationLabel: durationSeconds ? formatDuration(durationSeconds) : "—",
        bedsDurationLabel: formatPartDuration(group, "BEDS"),
        restDurationLabel: formatPartDuration(group, "REST"),
        bathDurationLabel: formatPartDuration(group, "BATH"),
        totalDurationLabel: durationSeconds ? formatDuration(durationSeconds) : "—",
      };
    })
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());

  return {
    roomNumber: room.number,
    found: true,
    period,
    date: businessDateKey(anchor),
    label,
    cleanCount: rows.length,
    rows: rows.map(({ startedAt: _startedAt, ...row }) => row),
  };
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
    loadedSessions,
    assignmentEvents,
    publicSnapshots,
    publicSessions,
    cartFillSessions,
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
      prisma.roomAssignmentEvent.findMany({
        where: {
          hotelId,
          businessDate: { gte: from, lt: to },
        },
        orderBy: [{ createdAt: "asc" }],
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
      prisma.cartFillSession.findMany({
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

  const sessions = creditUnfinishedTeamParts(loadedSessions);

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
    if (session.taskRole === "TOTAL") continue;
    const roleTag =
      session.taskRole === "BEDS"
        ? "beds"
        : session.taskRole === "REST"
          ? "rest"
          : session.taskRole === "BATH"
            ? "bath"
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

  const assignmentByDay = new Map<
    string,
    {
      status: RoomStatus;
      guestStatus: GuestStayStatus;
      names: string[];
      housekeeperIds: string[];
    }
  >();
  for (const event of assignmentEvents) {
    const key = `${businessDateKey(event.businessDate)}:${event.roomNumber}`;
    const existing = assignmentByDay.get(key);
    const nextName = event.toHousekeeperName || (event.action === "UNASSIGNED" ? "Unassigned" : null);
    if (!existing) {
      const names = [event.fromHousekeeperName, nextName].filter((name): name is string => Boolean(name));
      assignmentByDay.set(key, {
        status: event.roomStatus,
        guestStatus: event.guestStatus,
        names: names.filter((name, index) => names.indexOf(name) === index),
        housekeeperIds: [event.fromHousekeeperId, event.toHousekeeperId].filter(
          (id): id is string => Boolean(id)
        ),
      });
      continue;
    }
    if (nextName && existing.names[existing.names.length - 1] !== nextName) {
      existing.names.push(nextName);
    }
    if (event.toHousekeeperId && !existing.housekeeperIds.includes(event.toHousekeeperId)) {
      existing.housekeeperIds.push(event.toHousekeeperId);
    }
    if (event.fromHousekeeperId && !existing.housekeeperIds.includes(event.fromHousekeeperId)) {
      existing.housekeeperIds.push(event.fromHousekeeperId);
    }
  }

  const sessionStartByDay = new Map<string, { status: RoomStatus | null; guestStatus: GuestStayStatus | null }>();
  for (const session of sessions) {
    const key = `${businessDateKey(session.businessDate)}:${session.roomNumber}`;
    if (sessionStartByDay.has(key)) continue;
    if (session.assignedStatus || session.assignedGuestStatus) {
      sessionStartByDay.set(key, {
        status: session.assignedStatus,
        guestStatus: session.assignedGuestStatus,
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
      assignedLabel:
        assignedHousekeeperLabel(assignmentByDay.get(`${date}:${row.roomNumber}`)?.names) ??
        cleaner?.housekeeperName ??
        row.housekeeperName,
      assignmentStatusLabel: assignmentStatusLabel(
        assignmentByDay.get(`${date}:${row.roomNumber}`),
        sessionStartByDay.get(`${date}:${row.roomNumber}`),
        null,
        row.guestStatus
      ),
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
        assignedLabel:
          assignedHousekeeperLabel(assignmentByDay.get(`${openKey}:${room.number}`)?.names) ??
          cleaner?.housekeeperName ??
          room.housekeeper?.name ??
          null,
        assignmentStatusLabel: assignmentStatusLabel(
          assignmentByDay.get(`${openKey}:${room.number}`),
          sessionStartByDay.get(`${openKey}:${room.number}`),
          room.status === RoomStatus.VACANT_DIRTY ? room.status : null,
          room.guestStatus
        ),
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
      if (assignmentByDay.get(`${row.date}:${row.roomNumber}`)?.housekeeperIds.includes(employeeId)) {
        return true;
      }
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
  const stayCounts = {
    checkouts: roomRecords.filter((room) => room.guestStatus === GuestStayStatus.CHECKED_OUT).length,
    departing: roomRecords.filter((room) => room.guestStatus === GuestStayStatus.DEPARTING).length,
    stayovers: roomRecords.filter((room) => room.guestStatus === GuestStayStatus.STAYOVER).length,
  };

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
    const created = {
      id,
      name: name || "Unassigned",
      rooms: 0,
      totalSeconds: 0,
      unfinished: 0,
    };
    employeeStats.set(id, created);
    return created;
  };
  for (const employee of employees) {
    if (employeeId && employee.id !== employeeId) continue;
    ensureEmployee(employee.id, employee.name);
  }

  type DayWorkSpan = {
    housekeeperId: string;
    housekeeperName: string;
    cartStart: number | null;
    firstRoomStart: number | null;
    lastRoomFinish: number | null;
    rooms: number;
  };
  const daySpans = new Map<string, DayWorkSpan>();
  const ensureDaySpan = (housekeeperId: string | null, housekeeperName: string | null, day: Date) => {
    const id = housekeeperId || "unassigned";
    const key = `${id}:${businessDateKey(day)}`;
    const existing = daySpans.get(key);
    if (existing) {
      if (existing.housekeeperName === "Unassigned" && housekeeperName) {
        existing.housekeeperName = housekeeperName;
      }
      return existing;
    }
    const created: DayWorkSpan = {
      housekeeperId: id,
      housekeeperName: housekeeperName || "Unassigned",
      cartStart: null,
      firstRoomStart: null,
      lastRoomFinish: null,
      rooms: 0,
    };
    daySpans.set(key, created);
    return created;
  };

  for (const session of sessions) {
    if (session.taskRole === "TOTAL") continue;
    if (employeeId && session.housekeeperId !== employeeId) continue;
    const row = ensureEmployee(session.housekeeperId || "unassigned", session.housekeeperName || "Unassigned");
    if (session.outcome === CleaningOutcome.UNFINISHED) row.unfinished += 1;
    const span = ensureDaySpan(session.housekeeperId, session.housekeeperName, session.businessDate);
    const started = session.startedAt.getTime();
    if (span.firstRoomStart == null || started < span.firstRoomStart) span.firstRoomStart = started;
    if (
      session.outcome &&
      FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
      session.durationSeconds != null &&
      !isInspectionClose(session, sessions.filter((other) => other.roomNumber === session.roomNumber && other.businessDate.getTime() === session.businessDate.getTime()))
    ) {
      row.rooms += 1;
      span.rooms += 1;
      const finished = (session.finishedAt ?? session.startedAt).getTime();
      if (span.lastRoomFinish == null || finished > span.lastRoomFinish) span.lastRoomFinish = finished;
    }
  }
  for (const session of publicSessions) {
    if (employeeId && session.housekeeperId !== employeeId) continue;
    const row = ensureEmployee(session.housekeeperId || "unassigned", session.housekeeperName || "Unassigned");
    if (session.outcome === CleaningOutcome.UNFINISHED) row.unfinished += 1;
  }
  for (const session of cartFillSessions) {
    if (employeeId && session.housekeeperId !== employeeId) continue;
    const row = ensureEmployee(session.housekeeperId || "unassigned", session.housekeeperName || "Unassigned");
    if (session.outcome === CleaningOutcome.UNFINISHED) row.unfinished += 1;
    const span = ensureDaySpan(session.housekeeperId, session.housekeeperName, session.businessDate);
    const started = session.startedAt.getTime();
    if (span.cartStart == null || started < span.cartStart) span.cartStart = started;
  }
  for (const span of daySpans.values()) {
    const row = ensureEmployee(span.housekeeperId, span.housekeeperName);
    const starts = [span.cartStart, span.firstRoomStart].filter((value): value is number => value != null);
    const start = starts.length ? Math.min(...starts) : null;
    if (start != null && span.lastRoomFinish != null && span.lastRoomFinish > start) {
      row.totalSeconds += Math.round((span.lastRoomFinish - start) / 1000);
    }
  }

  const finishedParts = sessions.filter(
    (session) =>
      session.taskRole !== "TOTAL" &&
      (!employeeId || session.housekeeperId === employeeId) &&
      session.outcome &&
      FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
      session.durationSeconds != null &&
      !isInspectionClose(
        session,
        sessions.filter(
          (other) =>
            other.roomNumber === session.roomNumber &&
            other.businessDate.getTime() === session.businessDate.getTime()
        )
      )
  );
  const roomCompletions = roomCleanCompletions(sessions);
  const finishedPublic = publicSessions.filter(
    (session) =>
      (!employeeId || session.housekeeperId === employeeId) &&
      session.outcome &&
      FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
      session.durationSeconds != null
  );
  const finished = employeeId ? [...finishedParts, ...finishedPublic] : [...roomCompletions, ...finishedPublic];
  const totalSeconds = employeeId
    ? finishedParts.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0) +
      finishedPublic.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0)
    : roomCompletions.reduce((sum, row) => sum + row.durationSeconds, 0) +
      finishedPublic.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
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
    if (role === "BATH") return " · Bath";
    if (role === "TOTAL") return " · Room total";
    return "";
  };

  const roomGuestByDay = new Map(
    roomRecords.map((row) => [`${row.date}:${row.roomNumber}`, row.guestStatus] as const)
  );

  const cleanedRoomRows = sessions
    .filter(
      (session) =>
        session.taskRole !== "TOTAL" &&
        session.outcome !== CleaningOutcome.RESTARTED &&
        session.outcome &&
        FINISHED_OUTCOMES.includes(session.outcome as (typeof FINISHED_OUTCOMES)[number]) &&
        (!employeeId || session.housekeeperId === employeeId) &&
        !isInspectionClose(
          session,
          sessions.filter(
            (other) =>
              other.roomNumber === session.roomNumber &&
              other.businessDate.getTime() === session.businessDate.getTime()
          )
        )
    )
    .map((session) => ({
      date: businessDateKey(session.businessDate),
      roomNumber: session.roomNumber,
      housekeeperId: session.housekeeperId,
      housekeeperName: `${session.housekeeperName || "Unassigned"}${taskRoleSuffix(session.taskRole)}`,
      startedLabel: formatHotelTime(session.startedAt, zone),
      finishedLabel: formatHotelTime(session.finishedAt, zone),
      durationLabel: session.durationSeconds != null ? formatDuration(session.durationSeconds) : "—",
      outcomeLabel: outcomeLabel(session.outcome),
      assignmentStatusLabel: assignmentStatusLabel(
        assignmentByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`),
        session.assignedStatus || session.assignedGuestStatus
          ? { status: session.assignedStatus, guestStatus: session.assignedGuestStatus }
          : sessionStartByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`),
        null,
        roomGuestByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`) ?? null
      ),
      startedAt: session.startedAt,
    }))
    .sort((a, b) => {
      const byDate = a.date.localeCompare(b.date);
      if (byDate) return byDate;
      const byRoom = a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
      if (byRoom) return byRoom;
      return a.startedAt.getTime() - b.startedAt.getTime();
    });

  const cleaningTimingRows = [
    ...sessions.map((session) => ({
      kind: "room" as const,
      taskRole: session.taskRole,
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
      assignedLabel: assignedHousekeeperLabel(
        assignmentByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`)?.names
      ),
      assignmentStatusLabel: assignmentStatusLabel(
        assignmentByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`),
        session.assignedStatus || session.assignedGuestStatus
          ? { status: session.assignedStatus, guestStatus: session.assignedGuestStatus }
          : sessionStartByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`),
        null,
        roomGuestByDay.get(`${businessDateKey(session.businessDate)}:${session.roomNumber}`) ?? null
      ),
    })),
    ...publicSessions.map((session) => ({
      kind: "public" as const,
      taskRole: "SOLO" as const,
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
      assignedLabel: null as string | null,
      assignmentStatusLabel: null as string | null,
    })),
    ...cartFillSessions.map((session) => ({
      kind: "cart" as const,
      taskRole: "SOLO" as const,
      label: "Cart fill",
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
      assignedLabel: null as string | null,
      assignmentStatusLabel: null as string | null,
    })),
  ]
    .filter((row) => !employeeId || row.housekeeperId === employeeId)
    .filter((row) => row.outcome !== CleaningOutcome.RESTARTED)
    .filter((row) => row.taskRole !== "TOTAL" || !employeeId)
    .filter((row) => {
      if (row.kind !== "room") return true;
      const session = sessions.find(
        (item) =>
          item.roomNumber === row.label &&
          item.startedAt.getTime() === row.startedAt.getTime() &&
          item.taskRole === row.taskRole
      );
      if (!session) return true;
      return !isInspectionClose(
        session,
        sessions.filter(
          (other) =>
            other.roomNumber === session.roomNumber &&
            other.businessDate.getTime() === session.businessDate.getTime()
        )
      );
    });

  if (!employeeId) {
    const roomsWithTotal = new Set(
      sessions
        .filter((session) => session.taskRole === "TOTAL")
        .map((session) => `${businessDateKey(session.businessDate)}:${session.roomNumber}`)
    );
    for (const completion of roomCompletions) {
      const teamParts = completion.sessions.filter((session) =>
        session.taskRole === "BEDS" || session.taskRole === "REST" || session.taskRole === "BATH"
      );
      if (!teamParts.length) continue;
      const key = `${businessDateKey(completion.businessDate)}:${completion.roomNumber}` as `${string}:${string}`;
      if (roomsWithTotal.has(key)) continue;
      cleaningTimingRows.push({
        kind: "room",
        taskRole: "TOTAL",
        label: completion.roomNumber,
        date: businessDateKey(completion.businessDate),
        housekeeperId: null,
        housekeeperName: `Team total${taskRoleSuffix("TOTAL")}`,
        startedAt: completion.startedAt,
        finishedAt: completion.finishedAt,
        startedLabel: formatHotelTime(completion.startedAt, zone),
        finishedLabel: formatHotelTime(completion.finishedAt, zone),
        outcome: completion.outcome === "READY_TO_INSPECT" ? CleaningOutcome.READY_TO_INSPECT : CleaningOutcome.CLEAN,
        outcomeLabel: outcomeLabel(
          completion.outcome === "READY_TO_INSPECT" ? CleaningOutcome.READY_TO_INSPECT : CleaningOutcome.CLEAN
        ),
        durationSeconds: completion.durationSeconds,
        durationLabel: formatDuration(completion.durationSeconds),
        assignedLabel: assignedHousekeeperLabel(assignmentByDay.get(key)?.names),
        assignmentStatusLabel: assignmentStatusLabel(
          assignmentByDay.get(key),
          sessionStartByDay.get(key),
          null,
          roomGuestByDay.get(key) ?? null
        ),
      });
    }
  }

  cleaningTimingRows.sort((a, b) => {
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
    stayCounts,
    roomCount: roomRecords.length,
    roomRows: period === "day" ? roomRecords : [],
    publicAreaRows: period === "day" ? publicAreaRecords : [],
    cleanedRoomRows: employeeId ? cleanedRoomRows : [],
    cleaningTimingRows,
    employeeRows: [...employeeStats.values()]
      .map((row) => ({
        ...row,
        avgMinutes: row.rooms ? Math.round(row.totalSeconds / row.rooms / 60) : 0,
        totalMinutes: Math.round(row.totalSeconds / 60),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    avgCleaningTime: employeeId
      ? finished.length
        ? Math.round(totalSeconds / finished.length / 60)
        : 0
      : averageTimedCleaningMinutes(roomCompletions),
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
