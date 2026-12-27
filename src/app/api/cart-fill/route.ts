import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { UserRole } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { finishCartFill, housekeeperHasRoomAssignment, startCartFill } from "@/lib/cart-fill";

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const role = session.user.role;
  if (
    role !== UserRole.HOUSEKEEPER &&
    role !== UserRole.INSPECTOR &&
    role !== UserRole.HEAD_HOUSEKEEPER &&
    role !== UserRole.EXECUTIVE_HOUSEKEEPER &&
    role !== UserRole.HOUSEKEEPING_MANAGER
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");

  if (action === "start") {
    const assigned = await housekeeperHasRoomAssignment(session.user.hotelId, session.user.id);
    if (!assigned) {
      return NextResponse.json({ error: "Cart fill is available after rooms are assigned" }, { status: 400 });
    }
    const result = await startCartFill({
      hotelId: session.user.hotelId,
      housekeeperId: session.user.id,
      housekeeperName: session.user.name ?? null,
    });
    return NextResponse.json({ success: true, session: result.session });
  }

  if (action === "finish") {
    const finished = await finishCartFill({
      hotelId: session.user.hotelId,
      housekeeperId: session.user.id,
    });
    if (!finished) return NextResponse.json({ error: "Start cart fill first" }, { status: 400 });
    return NextResponse.json({ success: true, session: finished });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
