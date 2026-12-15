import { CleaningOutcome, PublicAreaKind, PublicAreaStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { businessDate } from "@/lib/business-day";

export const DEFAULT_PUBLIC_AREAS: Array<{
  kind: PublicAreaKind;
  name: string;
  sortOrder: number;
  estimatedMinutes: number;
}> = [
  { kind: PublicAreaKind.POOL, name: "Pool", sortOrder: 10, estimatedMinutes: 30 },
  { kind: PublicAreaKind.PUBLIC_BATHROOM, name: "Public bathroom", sortOrder: 20, estimatedMinutes: 20 },
  { kind: PublicAreaKind.GUEST_LAUNDRY, name: "Guest laundry", sortOrder: 30, estimatedMinutes: 20 },
  { kind: PublicAreaKind.HALLWAY, name: "Hallway 1", sortOrder: 40, estimatedMinutes: 25 },
  { kind: PublicAreaKind.HALLWAY, name: "Hallway 2", sortOrder: 41, estimatedMinutes: 25 },
  { kind: PublicAreaKind.HALLWAY, name: "Hallway 3", sortOrder: 42, estimatedMinutes: 25 },
  { kind: PublicAreaKind.STAIRWAY, name: "Stairway 1", sortOrder: 50, estimatedMinutes: 20 },
  { kind: PublicAreaKind.STAIRWAY, name: "Stairway 2", sortOrder: 51, estimatedMinutes: 20 },
  { kind: PublicAreaKind.ELEVATOR, name: "Elevator", sortOrder: 60, estimatedMinutes: 15 },
];

/** Legacy single areas replaced by numbered Hallway / Stairway rows. */
const LEGACY_PUBLIC_AREA_NAMES = ["Hallways", "Stairways"] as const;

export const PUBLIC_AREA_KIND_OPTIONS: Array<{ value: PublicAreaKind; label: string }> = [
  { value: PublicAreaKind.POOL, label: "Pool" },
  { value: PublicAreaKind.PUBLIC_BATHROOM, label: "Public bathroom" },
  { value: PublicAreaKind.GUEST_LAUNDRY, label: "Guest laundry" },
  { value: PublicAreaKind.HALLWAY, label: "Hallway" },
  { value: PublicAreaKind.STAIRWAY, label: "Stairway" },
  { value: PublicAreaKind.ELEVATOR, label: "Elevator" },
  { value: PublicAreaKind.OTHER, label: "Other" },
];

export const PUBLIC_AREA_STATUS_CONFIG = {
  DIRTY: { label: "Dirty", className: "bg-red-50 text-red-700" },
  CLEANING: { label: "Cleaning", className: "bg-yellow-50 text-yellow-700" },
  CLEAN: { label: "Clean", className: "bg-green-50 text-green-700" },
} as const;

const KIND_VALUES = new Set<string>(Object.values(PublicAreaKind));

export function parsePublicAreaKind(value: unknown): PublicAreaKind | null {
  const kind = String(value || "");
  return KIND_VALUES.has(kind) ? (kind as PublicAreaKind) : null;
}

/** Create the default public areas for a hotel if they are missing. */
export async function ensureDefaultPublicAreas(hotelId: string) {
  await prisma.publicArea.updateMany({
    where: { hotelId, name: { in: [...LEGACY_PUBLIC_AREA_NAMES] }, active: true },
    data: { active: false, housekeeperId: null },
  });

  const existing = await prisma.publicArea.findMany({
    where: { hotelId },
    select: { kind: true, name: true },
  });
  const have = new Set(existing.map((row) => `${row.kind}:${row.name}`));
  const missing = DEFAULT_PUBLIC_AREAS.filter((row) => !have.has(`${row.kind}:${row.name}`));
  if (!missing.length) return;

  await prisma.publicArea.createMany({
    data: missing.map((row) => ({
      hotelId,
      kind: row.kind,
      name: row.name,
      sortOrder: row.sortOrder,
      estimatedMinutes: row.estimatedMinutes,
      status: PublicAreaStatus.DIRTY,
    })),
  });
}

export async function listPublicAreas(hotelId: string, housekeeperId?: string) {
  await ensureDefaultPublicAreas(hotelId);
  return prisma.publicArea.findMany({
    where: {
      hotelId,
      active: true,
      ...(housekeeperId ? { housekeeperId } : {}),
    },
    include: { housekeeper: { select: { id: true, name: true } } },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export async function createPublicArea(input: {
  hotelId: string;
  name: string;
  kind: PublicAreaKind;
  estimatedMinutes?: number;
}) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Name is required");
  if (name.length > 80) throw new Error("Name is too long");

  const estimatedMinutes = Math.min(
    240,
    Math.max(5, Math.round(input.estimatedMinutes ?? 20) || 20)
  );

  const maxSort = await prisma.publicArea.aggregate({
    where: { hotelId: input.hotelId },
    _max: { sortOrder: true },
  });
  const sortOrder = (maxSort._max.sortOrder ?? 0) + 10;

  const existing = await prisma.publicArea.findFirst({
    where: { hotelId: input.hotelId, kind: input.kind, name },
  });
  if (existing) {
    if (existing.active) throw new Error("A public area with this name already exists");
    return prisma.publicArea.update({
      where: { id: existing.id },
      data: {
        active: true,
        status: PublicAreaStatus.DIRTY,
        housekeeperId: null,
        cleaningStartedAt: null,
        estimatedMinutes,
        sortOrder,
      },
      include: { housekeeper: { select: { id: true, name: true } } },
    });
  }

  return prisma.publicArea.create({
    data: {
      hotelId: input.hotelId,
      kind: input.kind,
      name,
      sortOrder,
      estimatedMinutes,
      status: PublicAreaStatus.DIRTY,
    },
    include: { housekeeper: { select: { id: true, name: true } } },
  });
}

export async function deactivatePublicArea(hotelId: string, publicAreaId: string) {
  const area = await prisma.publicArea.findFirst({
    where: { id: publicAreaId, hotelId, active: true },
  });
  if (!area) return null;
  return prisma.publicArea.update({
    where: { id: area.id },
    data: {
      active: false,
      housekeeperId: null,
      cleaningStartedAt: null,
    },
  });
}

async function housekeeperName(housekeeperId: string | null | undefined) {
  if (!housekeeperId) return null;
  const user = await prisma.user.findUnique({
    where: { id: housekeeperId },
    select: { name: true },
  });
  return user?.name ?? null;
}

async function hotelZone(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  return hotel?.timezone;
}

export async function beginPublicAreaCleaning(input: {
  hotelId: string;
  publicAreaId: string;
  name: string;
  housekeeperId: string | null;
}): Promise<{ resumed: boolean; startedAt: Date }> {
  const open = await prisma.publicAreaCleaningSession.findMany({
    where: { publicAreaId: input.publicAreaId, finishedAt: null },
    orderBy: { startedAt: "asc" },
  });
  if (open.length > 0) {
    const keep = open[0];
    const extraIds = open.slice(1).map((session) => session.id);
    if (extraIds.length) {
      await prisma.publicAreaCleaningSession.deleteMany({
        where: { id: { in: extraIds }, finishedAt: null },
      });
    }
    return { resumed: true, startedAt: keep.startedAt };
  }

  const startedAt = new Date();
  await prisma.publicAreaCleaningSession.create({
    data: {
      hotelId: input.hotelId,
      publicAreaId: input.publicAreaId,
      name: input.name,
      housekeeperId: input.housekeeperId,
      housekeeperName: await housekeeperName(input.housekeeperId),
      businessDate: businessDate(startedAt, await hotelZone(input.hotelId)),
      startedAt,
    },
  });
  return { resumed: false, startedAt };
}

export async function finishPublicAreaCleaning(input: {
  hotelId: string;
  publicAreaId: string;
  name: string;
  housekeeperId: string | null;
  cleaningStartedAt: Date | null;
}) {
  const finishedAt = new Date();
  const open = await prisma.publicAreaCleaningSession.findFirst({
    where: { publicAreaId: input.publicAreaId, finishedAt: null },
    orderBy: { startedAt: "desc" },
  });

  if (open) {
    const durationSeconds = Math.max(0, Math.round((finishedAt.getTime() - open.startedAt.getTime()) / 1000));
    const housekeeperId = open.housekeeperId ?? input.housekeeperId;
    await prisma.publicAreaCleaningSession.updateMany({
      where: { id: open.id, finishedAt: null },
      data: {
        finishedAt,
        durationSeconds,
        outcome: CleaningOutcome.CLEAN,
        housekeeperId,
        housekeeperName: open.housekeeperName ?? (await housekeeperName(housekeeperId)),
      },
    });
    return;
  }

  const startedAt = input.cleaningStartedAt ?? finishedAt;
  const durationSeconds = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000));
  await prisma.publicAreaCleaningSession.create({
    data: {
      hotelId: input.hotelId,
      publicAreaId: input.publicAreaId,
      name: input.name,
      housekeeperId: input.housekeeperId,
      housekeeperName: await housekeeperName(input.housekeeperId),
      businessDate: businessDate(startedAt, await hotelZone(input.hotelId)),
      startedAt,
      finishedAt,
      durationSeconds,
      outcome: CleaningOutcome.CLEAN,
    },
  });
}
