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
      "When assigning rooms, pick one person for beds and another for the rest of the room. Add a third person for the bathroom when needed.",
  },
] as const;

export const TASK_ROLE_LABEL: Record<CleaningTaskRole, string> = {
  SOLO: "Whole room",
  BEDS: "Beds",
  REST: "Rest of room",
  BATH: "Bathroom",
  TOTAL: "Room total",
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
  bathHousekeeperId?: string | null;
};

export function isTeamPartRole(taskRole: CleaningTaskRole | null | undefined): boolean {
  return (
    taskRole === CleaningTaskRole.BEDS ||
    taskRole === CleaningTaskRole.REST ||
    taskRole === CleaningTaskRole.BATH
  );
}

/** True when this user is assigned to the room in any role. */
export function isAssignedToRoom(
  room: RoomAssignmentFields,
  userId: string
): boolean {
  return (
    room.housekeeperId === userId ||
    room.bedHousekeeperId === userId ||
    room.restHousekeeperId === userId ||
    room.bathHousekeeperId === userId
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
  if (style === CleaningStyle.TEAM && (room.bedHousekeeperId || room.restHousekeeperId || room.bathHousekeeperId)) {
    const roles: CleaningTaskRole[] = [];
    if (room.bedHousekeeperId === userId) roles.push(CleaningTaskRole.BEDS);
    if (room.restHousekeeperId === userId) roles.push(CleaningTaskRole.REST);
    if (room.bathHousekeeperId === userId) roles.push(CleaningTaskRole.BATH);
    if (roles.length > 1) return CleaningTaskRole.SOLO;
    if (roles.length === 1) return roles[0];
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
  bathHousekeeperName?: string | null;
  bedHousekeeper?: { name: string } | null;
  restHousekeeper?: { name: string } | null;
  bathHousekeeper?: { name: string } | null;
  housekeeper?: { name: string } | null;
  bedHousekeeperId?: string | null;
  restHousekeeperId?: string | null;
  bathHousekeeperId?: string | null;
}): string {
  const beds =
    room.bedHousekeeperName ?? room.bedHousekeeper?.name ?? null;
  const rest =
    room.restHousekeeperName ?? room.restHousekeeper?.name ?? null;
  const bath =
    room.bathHousekeeperName ?? room.bathHousekeeper?.name ?? null;
  const solo = room.housekeeperName ?? room.housekeeper?.name ?? null;
  if (room.bedHousekeeperId || room.restHousekeeperId || room.bathHousekeeperId || beds || rest || bath) {
    const parts: string[] = [];
    if (beds) parts.push(`Beds: ${beds}`);
    if (bath) parts.push(`Bath: ${bath}`);
    if (rest) parts.push(`Rest: ${rest}`);
    if (parts.length) return parts.join(" · ");
  }
  return solo ?? "Unassigned";
}

export function isTeamAssigned(room: {
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
  bathHousekeeperId?: string | null;
}): boolean {
  return Boolean(room.bedHousekeeperId || room.restHousekeeperId || room.bathHousekeeperId);
}

export function teamPartsComplete(room: {
  bedsCompletedAt: Date | null;
  restCompletedAt: Date | null;
  bathCompletedAt?: Date | null;
  bedHousekeeperId: string | null;
  restHousekeeperId: string | null;
  bathHousekeeperId?: string | null;
}): boolean {
  const bedsNeeded = Boolean(room.bedHousekeeperId);
  const restNeeded = Boolean(room.restHousekeeperId);
  const bathNeeded = Boolean(room.bathHousekeeperId);
  if (!bedsNeeded && !restNeeded && !bathNeeded) return false;
  const bedsDone = !bedsNeeded || room.bedsCompletedAt != null;
  const restDone = !restNeeded || room.restCompletedAt != null;
  const bathDone = !bathNeeded || room.bathCompletedAt != null;
  return bedsDone && restDone && bathDone;
}

/** Whether this user's team part is already finished. */
export function myPartCompleted(
  room: {
    bedsCompletedAt: Date | null;
    restCompletedAt: Date | null;
    bathCompletedAt?: Date | null;
  },
  taskRole: CleaningTaskRole | null
): boolean {
  if (taskRole === CleaningTaskRole.BEDS) return room.bedsCompletedAt != null;
  if (taskRole === CleaningTaskRole.REST) return room.restCompletedAt != null;
  if (taskRole === CleaningTaskRole.BATH) return room.bathCompletedAt != null;
  return false;
}

export function startLabelForTask(taskRole: CleaningTaskRole | null): string {
  if (taskRole === CleaningTaskRole.BEDS) return "Start beds";
  if (taskRole === CleaningTaskRole.BATH) return "Start bathroom";
  if (taskRole === CleaningTaskRole.REST) return "Start rest of room";
  return "Start Cleaning";
}

export function finishLabelForTask(
  taskRole: CleaningTaskRole | null,
  inspectWorkflow: boolean
): string {
  if (taskRole === CleaningTaskRole.BEDS) return "Beds done";
  if (taskRole === CleaningTaskRole.BATH) return "Bathroom done";
  if (taskRole === CleaningTaskRole.REST) {
    return inspectWorkflow ? "Rest done · ready to inspect" : "Rest done · mark clean";
  }
  return inspectWorkflow ? "Ready to inspect" : "Mark clean";
}

export function waitingOnTeamLabel(
  room: {
    bedHousekeeperId?: string | null;
    restHousekeeperId?: string | null;
    bathHousekeeperId?: string | null;
    bedsCompletedAt?: Date | string | null;
    restCompletedAt?: Date | string | null;
    bathCompletedAt?: Date | string | null;
  },
  taskRole: CleaningTaskRole | null
): string {
  const pending: string[] = [];
  if (room.bedHousekeeperId && !room.bedsCompletedAt && taskRole !== CleaningTaskRole.BEDS) pending.push("beds");
  if (room.bathHousekeeperId && !room.bathCompletedAt && taskRole !== CleaningTaskRole.BATH) pending.push("bathroom");
  if (room.restHousekeeperId && !room.restCompletedAt && taskRole !== CleaningTaskRole.REST) pending.push("rest of room");
  if (!pending.length) return "Waiting for the rest of the team.";
  return `Waiting for ${pending.join(" and ")}.`;
}
