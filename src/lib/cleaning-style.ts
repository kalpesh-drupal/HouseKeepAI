import { CleaningStyle, CleaningTaskRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const CLEANING_STYLE_OPTIONS = [
  {
    value: CleaningStyle.SOLO,
    label: "One person per room",
    description: "Assign one housekeeper who cleans the whole room.",
  },
  {
    value: CleaningStyle.TEAM,
    label: "Team (beds + rest)",
    description:
      "When assigning rooms, pick one person for beds and another for the rest of the room.",
  },
] as const;

export const TASK_ROLE_LABEL: Record<CleaningTaskRole, string> = {
  SOLO: "Whole room",
  BEDS: "Beds",
  REST: "Rest of room",
};

export async function getHotelCleaningStyle(hotelId: string): Promise<CleaningStyle> {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { cleaningStyle: true },
  });
  return hotel?.cleaningStyle ?? CleaningStyle.SOLO;
}

export type RoomAssignmentFields = {
  housekeeperId: string | null;
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
};

/** True when this user is assigned to the room in any role. */
export function isAssignedToRoom(
  room: RoomAssignmentFields,
  userId: string
): boolean {
  return (
    room.housekeeperId === userId ||
    room.bedHousekeeperId === userId ||
    room.restHousekeeperId === userId
  );
}

/**
 * Which task this user should work on for the room.
 * Prefers explicit team role over legacy solo housekeeperId.
 */
export function taskRoleForUser(
  room: RoomAssignmentFields,
  userId: string,
  style: CleaningStyle
): CleaningTaskRole | null {
  if (style === CleaningStyle.TEAM && (room.bedHousekeeperId || room.restHousekeeperId)) {
    if (room.bedHousekeeperId === userId && room.restHousekeeperId === userId) {
      return CleaningTaskRole.SOLO;
    }
    if (room.bedHousekeeperId === userId) return CleaningTaskRole.BEDS;
    if (room.restHousekeeperId === userId) return CleaningTaskRole.REST;
    if (room.housekeeperId === userId) return CleaningTaskRole.SOLO;
    return null;
  }
  if (room.housekeeperId === userId || !room.housekeeperId) return CleaningTaskRole.SOLO;
  return null;
}

export function assignmentLabel(room: {
  housekeeperName?: string | null;
  bedHousekeeperName?: string | null;
  restHousekeeperName?: string | null;
  bedHousekeeper?: { name: string } | null;
  restHousekeeper?: { name: string } | null;
  housekeeper?: { name: string } | null;
  bedHousekeeperId?: string | null;
  restHousekeeperId?: string | null;
}): string {
  const beds =
    room.bedHousekeeperName ?? room.bedHousekeeper?.name ?? null;
  const rest =
    room.restHousekeeperName ?? room.restHousekeeper?.name ?? null;
  const solo = room.housekeeperName ?? room.housekeeper?.name ?? null;
  if (room.bedHousekeeperId || room.restHousekeeperId || beds || rest) {
    const parts: string[] = [];
    if (beds) parts.push(`Beds: ${beds}`);
    if (rest) parts.push(`Rest: ${rest}`);
    if (parts.length) return parts.join(" · ");
  }
  return solo ?? "Unassigned";
}

export function isTeamAssigned(room: {
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
}): boolean {
  return Boolean(room.bedHousekeeperId || room.restHousekeeperId);
}

export function teamPartsComplete(room: {
  bedsCompletedAt: Date | null;
  restCompletedAt: Date | null;
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
}): boolean {
  const bedsNeeded = Boolean(room.bedHousekeeperId);
  const restNeeded = Boolean(room.restHousekeeperId);
  if (!bedsNeeded && !restNeeded) return false;
  const bedsDone = !bedsNeeded || room.bedsCompletedAt != null;
  const restDone = !restNeeded || room.restCompletedAt != null;
  return bedsDone && restDone;
}

/** Whether this user's team part is already finished. */
export function myPartCompleted(
  room: {
    bedsCompletedAt: Date | null;
    restCompletedAt: Date | null;
  },
  taskRole: CleaningTaskRole | null
): boolean {
  if (taskRole === CleaningTaskRole.BEDS) return room.bedsCompletedAt != null;
  if (taskRole === CleaningTaskRole.REST) return room.restCompletedAt != null;
  return false;
}

export function finishLabelForTask(
  taskRole: CleaningTaskRole | null,
  inspectWorkflow: boolean
): string {
  if (taskRole === CleaningTaskRole.BEDS) return "Beds done";
  if (taskRole === CleaningTaskRole.REST) {
    return inspectWorkflow ? "Rest done · ready to inspect" : "Rest done · mark clean";
  }
  return inspectWorkflow ? "Ready to inspect" : "Mark clean";
}
