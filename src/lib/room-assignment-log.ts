import {
  GuestStayStatus,
  RoomAssignmentAction,
  RoomStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate } from "@/lib/business-day";

export type AssignmentRoom = {
  id: string;
  number: string;
  status: RoomStatus;
  guestStatus: GuestStayStatus;
  housekeeperId: string | null;
  housekeeperName: string | null;
  bedHousekeeperId?: string | null;
  bedHousekeeperName?: string | null;
  restHousekeeperId?: string | null;
  restHousekeeperName?: string | null;
  bathHousekeeperId?: string | null;
  bathHousekeeperName?: string | null;
};

export type AssignmentTarget = {
  housekeeperId: string | null;
  housekeeperName: string | null;
  bedHousekeeperId?: string | null;
  bedHousekeeperName?: string | null;
  restHousekeeperId?: string | null;
  restHousekeeperName?: string | null;
  bathHousekeeperId?: string | null;
  bathHousekeeperName?: string | null;
};

export function assignmentPersonLabel(input: {
  housekeeperName?: string | null;
  bedHousekeeperName?: string | null;
  restHousekeeperName?: string | null;
  bathHousekeeperName?: string | null;
}) {
  if (input.bedHousekeeperName || input.restHousekeeperName || input.bathHousekeeperName) {
    const beds = input.bedHousekeeperName || "Unassigned";
    const rest = input.restHousekeeperName || "Unassigned";
    const bath = input.bathHousekeeperName;
    return bath ? `Beds: ${beds}, Bath: ${bath}, Rest: ${rest}` : `Beds: ${beds}, Rest: ${rest}`;
  }
  return input.housekeeperName || null;
}

function sameAssignment(room: AssignmentRoom, next: AssignmentTarget) {
  return (
    (room.housekeeperId ?? null) === (next.housekeeperId ?? null) &&
    (room.bedHousekeeperId ?? null) === (next.bedHousekeeperId ?? null) &&
    (room.restHousekeeperId ?? null) === (next.restHousekeeperId ?? null) &&
    (room.bathHousekeeperId ?? null) === (next.bathHousekeeperId ?? null)
  );
}

function hasAssignee(room: {
  housekeeperId?: string | null;
  bedHousekeeperId?: string | null;
  restHousekeeperId?: string | null;
  bathHousekeeperId?: string | null;
  housekeeperName?: string | null;
}) {
  return Boolean(
    room.housekeeperId ||
      room.bedHousekeeperId ||
      room.restHousekeeperId ||
      room.bathHousekeeperId ||
      room.housekeeperName
  );
}

export async function loadAssignmentRooms(hotelId: string, roomIds: string[]) {
  const rooms = await prisma.room.findMany({
    where: { hotelId, id: { in: roomIds } },
    include: {
      housekeeper: { select: { name: true } },
      bedHousekeeper: { select: { name: true } },
      restHousekeeper: { select: { name: true } },
      bathHousekeeper: { select: { name: true } },
    },
  });
  return rooms.map((room) => ({
    id: room.id,
    number: room.number,
    status: room.status,
    guestStatus: room.guestStatus,
    housekeeperId: room.housekeeperId,
    housekeeperName: assignmentPersonLabel({
      housekeeperName: room.housekeeper?.name ?? null,
      bedHousekeeperName: room.bedHousekeeper?.name ?? null,
      restHousekeeperName: room.restHousekeeper?.name ?? null,
      bathHousekeeperName: room.bathHousekeeper?.name ?? null,
    }),
    bedHousekeeperId: room.bedHousekeeperId,
    bedHousekeeperName: room.bedHousekeeper?.name ?? null,
    restHousekeeperId: room.restHousekeeperId,
    restHousekeeperName: room.restHousekeeper?.name ?? null,
    bathHousekeeperId: room.bathHousekeeperId,
    bathHousekeeperName: room.bathHousekeeper?.name ?? null,
  }));
}

/** Save who the room was given to, and whether it was a stayover, checkout, or vacant dirty. */
export async function recordRoomAssignments(input: {
  hotelId: string;
  rooms: AssignmentRoom[];
  next: AssignmentTarget;
}) {
  const nextName = assignmentPersonLabel(input.next);
  const changed = input.rooms.filter((room) => !sameAssignment(room, input.next));
  if (!changed.length) return;

  const hotel = await prisma.hotel.findUnique({
    where: { id: input.hotelId },
    select: { timezone: true, businessDate: true },
  });
  const day = hotel?.businessDate ?? businessDate(new Date(), hotel?.timezone);
  const nextAssigned = Boolean(
    input.next.housekeeperId ||
    input.next.bedHousekeeperId ||
    input.next.restHousekeeperId ||
    input.next.bathHousekeeperId
  );

  await prisma.roomAssignmentEvent.createMany({
    data: changed.map((room) => {
      const action = !nextAssigned
        ? RoomAssignmentAction.UNASSIGNED
        : hasAssignee(room)
          ? RoomAssignmentAction.REASSIGNED
          : RoomAssignmentAction.ASSIGNED;
      return {
        hotelId: input.hotelId,
        roomId: room.id,
        roomNumber: room.number,
        businessDate: day,
        action,
        fromHousekeeperId: room.housekeeperId,
        fromHousekeeperName: room.housekeeperName,
        toHousekeeperId: input.next.housekeeperId,
        toHousekeeperName: nextName,
        roomStatus: room.status,
        guestStatus: room.guestStatus,
      };
    }),
  });
}
