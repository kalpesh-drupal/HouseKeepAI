import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canAssignHousekeepers, CLEANING_STAFF_ROLES } from "@/lib/utils";
import { ensureDefaultPublicAreas, listPublicAreas } from "@/lib/public-areas";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const areas = await listPublicAreas(session.user.hotelId);
  return NextResponse.json({ success: true, areas });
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
