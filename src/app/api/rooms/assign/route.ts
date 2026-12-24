import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canAssignHousekeepers, CLEANING_STAFF_ROLES } from "@/lib/utils";
import { loadAssignmentRooms, recordRoomAssignments } from "@/lib/room-assignment-log";

async function assertCleaningStaff(hotelId: string, userId: string | null) {
  if (!userId) return null;
  const hk = await prisma.user.findFirst({
    where: {
      id: userId,
      hotelId,
      role: { in: CLEANING_STAFF_ROLES },
      active: true,
    },
    select: { id: true, name: true },
  });
  if (!hk) throw new Error("Housekeeper not found");
  return hk;
}

/** Bulk assign (or unassign) rooms — solo one HK, or team beds + rest. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAssignHousekeepers(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const roomIds = Array.isArray(body.roomIds) ? body.roomIds.map(String) : [];
  const mode = body.mode === "team" ? "team" : body.mode === "unassign" ? "unassign" : "solo";

  if (roomIds.length === 0) {
    return NextResponse.json({ error: "Select at least one room" }, { status: 400 });
  }

  try {
    if (mode === "unassign" || (mode === "solo" && !body.housekeeperId && !body.bedHousekeeperId)) {
      const rooms = await loadAssignmentRooms(session.user.hotelId, roomIds);
      const result = await prisma.room.updateMany({
        where: { id: { in: roomIds }, hotelId: session.user.hotelId },
        data: {
          housekeeperId: null,
          bedHousekeeperId: null,
          restHousekeeperId: null,
          bathHousekeeperId: null,
          bedsCompletedAt: null,
          restCompletedAt: null,
          bathCompletedAt: null,
          bedsDurationSeconds: null,
          restDurationSeconds: null,
          bathDurationSeconds: null,
          totalCleanDurationSeconds: null,
        },
      });
      await recordRoomAssignments({
        hotelId: session.user.hotelId,
        rooms,
        next: { housekeeperId: null, housekeeperName: null },
      });
      return NextResponse.json({ success: true, assigned: result.count, mode: "unassign" });
    }

    if (mode === "team") {
      const bedHousekeeperId =
        body.bedHousekeeperId == null || body.bedHousekeeperId === ""
          ? null
          : String(body.bedHousekeeperId);
      const restHousekeeperId =
        body.restHousekeeperId == null || body.restHousekeeperId === ""
          ? null
          : String(body.restHousekeeperId);
      const bathHousekeeperId =
        body.bathHousekeeperId == null || body.bathHousekeeperId === ""
          ? null
          : String(body.bathHousekeeperId);

      if (!bedHousekeeperId || !restHousekeeperId) {
        return NextResponse.json(
          { error: "Pick both a beds housekeeper and a rest-of-room housekeeper" },
          { status: 400 }
        );
      }
      const teamIds = [bedHousekeeperId, restHousekeeperId, bathHousekeeperId].filter(Boolean);
      if (new Set(teamIds).size !== teamIds.length) {
        return NextResponse.json(
          { error: "Each team part should be a different person" },
          { status: 400 }
        );
      }

      const [beds, rest, bath] = await Promise.all([
        assertCleaningStaff(session.user.hotelId, bedHousekeeperId),
        assertCleaningStaff(session.user.hotelId, restHousekeeperId),
        assertCleaningStaff(session.user.hotelId, bathHousekeeperId),
      ]);

      const rooms = await loadAssignmentRooms(session.user.hotelId, roomIds);
      const result = await prisma.room.updateMany({
        where: { id: { in: roomIds }, hotelId: session.user.hotelId },
        data: {
          bedHousekeeperId,
          restHousekeeperId,
          bathHousekeeperId,
          // Keep primary housekeeper as rest-of-room for legacy displays / AI load.
          housekeeperId: restHousekeeperId,
          bedsCompletedAt: null,
          restCompletedAt: null,
          bathCompletedAt: null,
          bedsDurationSeconds: null,
          restDurationSeconds: null,
          bathDurationSeconds: null,
          totalCleanDurationSeconds: null,
        },
      });
      await recordRoomAssignments({
        hotelId: session.user.hotelId,
        rooms,
        next: {
          housekeeperId: restHousekeeperId,
          housekeeperName: rest?.name ?? null,
          bedHousekeeperId,
          bedHousekeeperName: beds?.name ?? null,
          restHousekeeperId,
          restHousekeeperName: rest?.name ?? null,
          bathHousekeeperId,
          bathHousekeeperName: bath?.name ?? null,
        },
      });

      return NextResponse.json({
        success: true,
        assigned: result.count,
        mode: "team",
        bedHousekeeperId,
        bedHousekeeperName: beds?.name ?? null,
        restHousekeeperId,
        restHousekeeperName: rest?.name ?? null,
        bathHousekeeperId,
        bathHousekeeperName: bath?.name ?? null,
      });
    }

    const housekeeperId =
      body.housekeeperId == null || body.housekeeperId === "" ? null : String(body.housekeeperId);
    const hk = await assertCleaningStaff(session.user.hotelId, housekeeperId);

    const rooms = await loadAssignmentRooms(session.user.hotelId, roomIds);
    const result = await prisma.room.updateMany({
      where: { id: { in: roomIds }, hotelId: session.user.hotelId },
      data: {
        housekeeperId,
        bedHousekeeperId: null,
        restHousekeeperId: null,
        bathHousekeeperId: null,
        bedsCompletedAt: null,
        restCompletedAt: null,
        bathCompletedAt: null,
        bedsDurationSeconds: null,
        restDurationSeconds: null,
        bathDurationSeconds: null,
        totalCleanDurationSeconds: null,
      },
    });
    await recordRoomAssignments({
      hotelId: session.user.hotelId,
      rooms,
      next: { housekeeperId, housekeeperName: hk?.name ?? null },
    });

    return NextResponse.json({
      success: true,
      assigned: result.count,
      mode: "solo",
      housekeeperId,
      housekeeperName: hk?.name ?? null,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not assign rooms";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
