import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { PublicAreaStatus, UserRole } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canAssignHousekeepers, CLEANING_STAFF_ROLES } from "@/lib/utils";
import {
  beginPublicAreaCleaning,
  deactivatePublicArea,
  finishPublicAreaCleaning,
} from "@/lib/public-areas";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");

  const area = await prisma.publicArea.findFirst({
    where: { id, hotelId: session.user.hotelId, active: true },
  });
  if (!area) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const role = session.user.role;
  const isStaff = CLEANING_STAFF_ROLES.includes(role);
  const canManage = canAssignHousekeepers(role);

  if (action === "assign_housekeeper") {
    if (!canManage) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const housekeeperId =
      body.housekeeperId == null || body.housekeeperId === "" ? null : String(body.housekeeperId);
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
      if (!hk) return NextResponse.json({ error: "Housekeeper not found" }, { status: 400 });
    }
    const updated = await prisma.publicArea.update({
      where: { id: area.id },
      data: { housekeeperId },
      include: { housekeeper: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, area: updated });
  }

  if (action === "start_cleaning") {
    if (!isStaff && !canManage) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (role === UserRole.HOUSEKEEPER && area.housekeeperId && area.housekeeperId !== session.user.id) {
      return NextResponse.json({ error: "This public area is assigned to someone else" }, { status: 403 });
    }
    const housekeeperId =
      role === UserRole.HOUSEKEEPER || !area.housekeeperId ? session.user.id : area.housekeeperId;
    const begun = await beginPublicAreaCleaning({
      hotelId: area.hotelId,
      publicAreaId: area.id,
      name: area.name,
      housekeeperId,
    });
    const updated = await prisma.publicArea.update({
      where: { id: area.id },
      data: {
        status: PublicAreaStatus.CLEANING,
        cleaningStartedAt: begun.startedAt,
        housekeeperId,
      },
      include: { housekeeper: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, area: updated });
  }

  if (action === "mark_clean") {
    if (!isStaff && !canManage) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (role === UserRole.HOUSEKEEPER && area.housekeeperId && area.housekeeperId !== session.user.id) {
      return NextResponse.json({ error: "This public area is assigned to someone else" }, { status: 403 });
    }
    if (area.status !== PublicAreaStatus.CLEANING) {
      return NextResponse.json(
        { error: "Please click Start cleaning first, then mark this area clean." },
        { status: 400 }
      );
    }
    const housekeeperId =
      role === UserRole.HOUSEKEEPER || !area.housekeeperId ? session.user.id : area.housekeeperId;
    await finishPublicAreaCleaning({
      hotelId: area.hotelId,
      publicAreaId: area.id,
      name: area.name,
      housekeeperId,
      cleaningStartedAt: area.cleaningStartedAt,
    });
    const updated = await prisma.publicArea.update({
      where: { id: area.id },
      data: {
        status: PublicAreaStatus.CLEAN,
        cleaningStartedAt: null,
        housekeeperId,
      },
      include: { housekeeper: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, area: updated });
  }

  if (action === "mark_dirty") {
    if (!canManage) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const updated = await prisma.publicArea.update({
      where: { id: area.id },
      data: {
        status: PublicAreaStatus.DIRTY,
        cleaningStartedAt: null,
      },
      include: { housekeeper: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, area: updated });
  }

  if (action === "remove") {
    if (!canManage) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const updated = await deactivatePublicArea(session.user.hotelId, area.id);
    if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
