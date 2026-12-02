import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canAssignHousekeepers, CLEANING_STAFF_ROLES } from "@/lib/utils";
import {
  createPublicArea,
  ensureDefaultPublicAreas,
  listPublicAreas,
  parsePublicAreaKind,
} from "@/lib/public-areas";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const areas = await listPublicAreas(session.user.hotelId);
  return NextResponse.json({ success: true, areas });
}

/** Create a custom public area for this hotel. */
export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAssignHousekeepers(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const kind = parsePublicAreaKind(body.kind);
  const name = typeof body.name === "string" ? body.name : "";
  const estimatedMinutes =
    body.estimatedMinutes == null || body.estimatedMinutes === ""
      ? undefined
      : Number(body.estimatedMinutes);

  if (!kind) {
    return NextResponse.json({ error: "Choose a public area type" }, { status: 400 });
  }
  if (!name.trim()) {
    return NextResponse.json({ error: "Enter a name for this public area" }, { status: 400 });
  }

  try {
    const area = await createPublicArea({
      hotelId: session.user.hotelId,
      name,
      kind,
      estimatedMinutes: Number.isFinite(estimatedMinutes) ? estimatedMinutes : undefined,
    });
    return NextResponse.json({ success: true, area });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not add public area";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/** Bulk assign (or unassign) public areas to a housekeeper. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAssignHousekeepers(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await ensureDefaultPublicAreas(session.user.hotelId);

  const body = await req.json().catch(() => ({}));
  const areaIds = Array.isArray(body.areaIds) ? body.areaIds.map(String) : [];
  const housekeeperId =
    body.housekeeperId == null || body.housekeeperId === "" ? null : String(body.housekeeperId);

  if (areaIds.length === 0) {
    return NextResponse.json({ error: "Select at least one public area" }, { status: 400 });
  }

  if (housekeeperId) {
    const hk = await prisma.user.findFirst({
      where: {
        id: housekeeperId,
        hotelId: session.user.hotelId,
        role: { in: CLEANING_STAFF_ROLES },
        active: true,
      },
      select: { id: true },
    });
    if (!hk) {
      return NextResponse.json({ error: "Housekeeper not found" }, { status: 400 });
    }
  }

  const result = await prisma.publicArea.updateMany({
    where: { id: { in: areaIds }, hotelId: session.user.hotelId, active: true },
    data: { housekeeperId },
  });

  return NextResponse.json({ success: true, assigned: result.count });
}
