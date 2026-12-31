import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CleaningStatus, CleaningTaskRole, CleaningWorkflow, RoomStatus, UserRole } from "@prisma/client";
import {
  canEditRoomInventory,
  deleteHotelRoom,
  resetRoomChecklist,
  updateHotelRoomInventory,
} from "@/lib/room-inventory";
import {
  canAssignHousekeepers,
  canInspectRooms,
  canSetRoomHkStatus,
  CLEANING_STAFF_ROLES,
  isCleaningStaff,
} from "@/lib/utils";
import {
  completeTeamTask,
  isAwaitingInspection,
  markRoomClean,
  markRoomDirty,
  markRoomReadyToInspect,
  roomUsesTeamFlow,
  sendRoomBackDirty,
} from "@/lib/room-cleaning";
import { canChooseCleanOutcome, canFinishCleaning } from "@/lib/mobile-routes";
import { canMarkDoNotDisturb } from "@/lib/stay";
import { beginCleaningSession } from "@/lib/cleaning-log";
import { loadAssignmentRooms, recordRoomAssignments } from "@/lib/room-assignment-log";
import { wasCleanedOnOpenBusinessDay } from "@/lib/pms/clean-hold";
import { isDeskStayStatus, setRoomGuestStay } from "@/lib/room-stay-update";
import { rollHotelDay } from "@/lib/day-roll";
import { getHotelCleaningWorkflow } from "@/lib/cleaning-workflow";
import { getHotelCleaningStyle, isAssignedToRoom, isTeamPartRole, taskRoleForUser } from "@/lib/cleaning-style";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canEditRoomInventory(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  try {
    const room = await deleteHotelRoom(session.user.hotelId, id);
    return NextResponse.json({ success: true, removed: room.number });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not delete room";
    const status = message === "Room not found" ? 404 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json();
  const { action, targetRoomId, notes, guestNotes, frontDeskNotes, number, type, floor, housekeeperId, extraMinutes, reason, stay } = body;

  // Inventory edit: room number / type / floor (hotel map source of truth)
  if (action === "update_inventory") {
    if (!canEditRoomInventory(session.user.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    try {
      const room = await updateHotelRoomInventory({
        hotelId: session.user.hotelId,
        roomId: id,
        number: number != null ? String(number) : undefined,
        type: type != null ? String(type) : undefined,
        floor: floor != null ? Number(floor) : undefined,
      });
      return NextResponse.json({
        success: true,
        room: { id: room.id, number: room.number, floor: room.floor, type: room.type },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not update room";
      const status =
        message === "Room not found"
          ? 404
          : message.includes("already exists") || message.includes("Invalid")
            ? 400
            : 500;
      return NextResponse.json({ error: message }, { status });
    }
  }

  const room = await prisma.room.findFirst({
    where: { id, hotelId: session.user.hotelId },
  });

  if (!room) return NextResponse.json({ error: "Room not found" }, { status: 404 });

  switch (action) {
    case "toggle_dnd": {
      if (
        (session.user.role === UserRole.HOUSEKEEPER || session.user.role === UserRole.INSPECTOR) &&
        !isAssignedToRoom(room, session.user.id)
      ) {
        return NextResponse.json({ error: "This room is not assigned to you" }, { status: 403 });
      }
      if (!room.doNotDisturb && !canMarkDoNotDisturb(room.guestStatus)) {
        return NextResponse.json({ error: "DND is only for rooms with a guest in house" }, { status: 400 });
      }
      const updated = await prisma.room.update({
        where: { id },
        data: { doNotDisturb: !room.doNotDisturb, manualLock: true },
      });
      return NextResponse.json({ success: true, doNotDisturb: updated.doNotDisturb });
    }

    case "start_cleaning": {
      await rollHotelDay(session.user.hotelId);
      if (room.doNotDisturb) {
        return NextResponse.json(
          { error: "This room is DND. Clear DND when the sign is gone, then start cleaning." },
          { status: 400 }
        );
      }
      const style = await getHotelCleaningStyle(session.user.hotelId);
      const taskRole =
        taskRoleForUser(room, session.user.id, style) ??
        (isCleaningStaff(session.user.role) ? CleaningTaskRole.SOLO : null);
      if (!taskRole && isCleaningStaff(session.user.role)) {
        return NextResponse.json({ error: "This room is not assigned to you" }, { status: 403 });
      }
      const role = taskRole ?? CleaningTaskRole.SOLO;

      const openSession = await prisma.cleaningSession.findFirst({
        where: { roomId: room.id, finishedAt: null, taskRole: role },
        select: { id: true },
      });
      const alreadyClean =
        (room.status === RoomStatus.VACANT_CLEAN || room.status === RoomStatus.INSPECTED) &&
        !openSession;
      if (alreadyClean) {
        return NextResponse.json({ success: true, already: "clean" });
      }

      // PMS import can flip a finished room back to dirty. Mark dirty clears
      // lastAppCleanAt, so a real second clean still starts. A retry does not.
      if (!openSession && room.status === RoomStatus.VACANT_DIRTY) {
        const cleanedToday = await wasCleanedOnOpenBusinessDay({
          hotelId: room.hotelId,
          lastAppCleanAt: room.lastAppCleanAt,
        });
        if (cleanedToday) {
          await prisma.room.update({
            where: { id: room.id },
            data: {
              status: RoomStatus.VACANT_CLEAN,
              cleaningStatus: CleaningStatus.COMPLETED,
              manualLock: true,
            },
          });
          return NextResponse.json({ success: true, already: "clean" });
        }
      }

      // Team: don't steal the other person's assignment. Solo: claim if unassigned / self.
      const nextHousekeeperId =
        roomUsesTeamFlow(style, room)
          ? room.housekeeperId
          : session.user.role === UserRole.HOUSEKEEPER || !room.housekeeperId
            ? session.user.id
            : room.housekeeperId;

      const begun = await beginCleaningSession({
        hotelId: room.hotelId,
        roomId: room.id,
        roomNumber: room.number,
        housekeeperId: session.user.id,
        taskRole: role,
        assignedStatus: room.status,
        assignedGuestStatus: room.guestStatus,
      });
      if (nextHousekeeperId !== room.housekeeperId) {
        const [assignmentRoom] = await loadAssignmentRooms(room.hotelId, [room.id]);
        const nextHousekeeper = nextHousekeeperId
          ? await prisma.user.findUnique({
              where: { id: nextHousekeeperId },
              select: { name: true },
            })
          : null;
        if (assignmentRoom) {
          await recordRoomAssignments({
            hotelId: room.hotelId,
            rooms: [assignmentRoom],
            next: {
              housekeeperId: nextHousekeeperId,
              housekeeperName: nextHousekeeper?.name ?? null,
            },
          });
        }
      }
      await prisma.room.update({
        where: { id },
        data: {
          status: RoomStatus.CLEANING,
          cleaningStatus: CleaningStatus.IN_PROGRESS,
          manualLock: true,
          cleaningStartedAt:
            room.cleaningStartedAt && room.status === RoomStatus.CLEANING
              ? room.cleaningStartedAt
              : begun.startedAt,
          housekeeperId: nextHousekeeperId,
          ...(begun.resumed
            ? {}
            : role === CleaningTaskRole.BEDS
              ? { bedsCompletedAt: null, bedsDurationSeconds: null }
              : role === CleaningTaskRole.REST
                ? { restCompletedAt: null, restDurationSeconds: null }
                : role === CleaningTaskRole.BATH
                  ? { bathCompletedAt: null, bathDurationSeconds: null }
                  : {
                      bedsCompletedAt: null,
                      restCompletedAt: null,
                      bathCompletedAt: null,
                      bedsDurationSeconds: null,
                      restDurationSeconds: null,
                      bathDurationSeconds: null,
                      totalCleanDurationSeconds: null,
                    }),
        },
      });
      if (!begun.resumed && room.status !== RoomStatus.CLEANING) await resetRoomChecklist(id);
      break;
    }

    case "finish_cleaning":
    case "mark_clean": {
      const openSession = await prisma.cleaningSession.findFirst({
        where: { roomId: room.id, finishedAt: null },
        select: { id: true },
      });
      if (
        (room.status === RoomStatus.VACANT_CLEAN || room.status === RoomStatus.INSPECTED) &&
        !openSession
      ) {
        return NextResponse.json({ success: true, already: "clean" });
      }
      const awaiting = isAwaitingInspection(room);
      const deskCanSet = canSetRoomHkStatus(session.user.role);
      const workflow = await getHotelCleaningWorkflow(session.user.hotelId);
      const style = await getHotelCleaningStyle(session.user.hotelId);
      const teamFlow = roomUsesTeamFlow(style, room);
      const actorRole = taskRoleForUser(room, session.user.id, style);

      // Team member finishing their part (not desk override / not inspection approval).
      if (teamFlow && !awaiting && !deskCanSet && actorRole && isTeamPartRole(actorRole)) {
        if (actorRole === CleaningTaskRole.BEDS && room.bedsCompletedAt) {
          return NextResponse.json({ error: "Beds already marked done for this room" }, { status: 400 });
        }
        if (actorRole === CleaningTaskRole.REST && room.restCompletedAt) {
          return NextResponse.json({ error: "Rest of room already marked done" }, { status: 400 });
        }
        if (actorRole === CleaningTaskRole.BATH && room.bathCompletedAt) {
          return NextResponse.json({ error: "Bathroom already marked done" }, { status: 400 });
        }
        if (!canFinishCleaning(room.status, room.cleaningStatus) && room.status !== RoomStatus.CLEANING) {
          return NextResponse.json(
            { error: "Please click Start cleaning first, then finish your part." },
            { status: 400 }
          );
        }
        const ownOpen = await prisma.cleaningSession.findFirst({
          where: { roomId: room.id, finishedAt: null, taskRole: actorRole },
          select: { id: true },
        });
        if (!ownOpen) {
          return NextResponse.json(
            { error: "Please click Start first, then finish your part." },
            { status: 400 }
          );
        }
        const finalOutcome =
          workflow === CleaningWorkflow.INSPECT ? "READY_TO_INSPECT" : "CLEAN";
        await completeTeamTask({
          room,
          actorId: session.user.id,
          taskRole: actorRole,
          finalOutcome,
        });
        break;
      }

      // Inspect workflow: housekeepers finish into the inspection queue, not PMS yet.
      if (
        workflow === CleaningWorkflow.INSPECT &&
        !deskCanSet &&
        !awaiting &&
        session.user.role === UserRole.HOUSEKEEPER
      ) {
        if (!canFinishCleaning(room.status, room.cleaningStatus)) {
          return NextResponse.json(
            { error: "Please click Start cleaning first, then send the room for inspection." },
            { status: 400 }
          );
        }
        if (teamFlow && actorRole) {
          await completeTeamTask({
            room,
            actorId: session.user.id,
            taskRole: actorRole,
            finalOutcome: "READY_TO_INSPECT",
          });
        } else {
          await markRoomReadyToInspect(room, session.user.id, true);
        }
        break;
      }
      if (deskCanSet) {
        if (room.status === RoomStatus.OUT_OF_INVENTORY) {
          return NextResponse.json({ error: "Out-of-inventory rooms cannot be marked clean here" }, { status: 400 });
        }
      } else {
        if (awaiting && !canInspectRooms(session.user.role)) {
          return NextResponse.json({ error: "Only the head housekeeper can mark this room clean" }, { status: 403 });
        }
        if (
          !awaiting &&
          !canFinishCleaning(room.status, room.cleaningStatus)
        ) {
          return NextResponse.json(
            { error: "Please click Start cleaning first, then mark the room clean." },
            { status: 400 }
          );
        }
        if (!awaiting && !canChooseCleanOutcome(room.status, room.cleaningStatus)) {
          return NextResponse.json({ error: "This room cannot be marked clean right now" }, { status: 400 });
        }
      }
      if (teamFlow && !awaiting && !deskCanSet && actorRole) {
        await completeTeamTask({
          room,
          actorId: session.user.id,
          taskRole: actorRole,
          finalOutcome: "CLEAN",
        });
      } else {
        await markRoomClean(room, session.user.id, isCleaningStaff(session.user.role));
      }
      break;
    }

    case "set_guest_stay": {
      if (!canSetRoomHkStatus(session.user.role)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (typeof stay !== "string" || !isDeskStayStatus(stay)) {
        return NextResponse.json({ error: "Choose checked out, departing, or stayover" }, { status: 400 });
      }
      const result = await setRoomGuestStay(room, stay);
      return NextResponse.json({ success: true, ...result });
    }

    case "mark_dirty": {
      if (!canSetRoomHkStatus(session.user.role)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (room.status === RoomStatus.VACANT_DIRTY && room.cleaningStatus === CleaningStatus.NOT_STARTED) {
        return NextResponse.json({ success: true, already: "dirty" });
      }
      if (room.status === RoomStatus.OUT_OF_INVENTORY) {
        return NextResponse.json({ error: "Out-of-inventory rooms cannot be marked dirty here" }, { status: 400 });
      }
      await markRoomDirty(room);
      break;
    }

    case "ready_to_inspect":
    case "request_inspection": {
      const openSession = await prisma.cleaningSession.findFirst({
        where: { roomId: room.id, finishedAt: null },
        select: { id: true },
      });
      if (
        (room.status === RoomStatus.VACANT_CLEAN || room.status === RoomStatus.INSPECTED) &&
        !openSession
      ) {
        return NextResponse.json({ success: true, already: "clean" });
      }
      const workflow = await getHotelCleaningWorkflow(session.user.hotelId);
      const style = await getHotelCleaningStyle(session.user.hotelId);
      if (
        workflow === CleaningWorkflow.DIRECT &&
        session.user.role === UserRole.HOUSEKEEPER &&
        !canSetRoomHkStatus(session.user.role)
      ) {
        return NextResponse.json(
          {
            error:
              "This property uses Direct to PMS. Click Mark clean after Start cleaning — the room will update the PMS.",
          },
          { status: 400 }
        );
      }
      if (!canFinishCleaning(room.status, room.cleaningStatus)) {
        return NextResponse.json(
          { error: "Please click Start cleaning first, then mark ready to inspect." },
          { status: 400 }
        );
      }
      if (!canChooseCleanOutcome(room.status, room.cleaningStatus)) {
        return NextResponse.json({ error: "This room cannot be sent for inspection right now" }, { status: 400 });
      }
      const actorRole = taskRoleForUser(room, session.user.id, style);
      if (roomUsesTeamFlow(style, room) && actorRole && isTeamPartRole(actorRole)) {
        const ownOpen = await prisma.cleaningSession.findFirst({
          where: { roomId: room.id, finishedAt: null, taskRole: actorRole },
          select: { id: true },
        });
        if (!ownOpen) {
          return NextResponse.json(
            { error: "Please click Start first, then finish your part." },
            { status: 400 }
          );
        }
        await completeTeamTask({
          room,
          actorId: session.user.id,
          taskRole: actorRole,
          finalOutcome: "READY_TO_INSPECT",
        });
      } else {
        await markRoomReadyToInspect(room, session.user.id, isCleaningStaff(session.user.role));
      }
      break;
    }

    case "send_back": {
      if (!canInspectRooms(session.user.role)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (!isAwaitingInspection(room)) {
        return NextResponse.json({ error: "This room is not waiting for inspection" }, { status: 400 });
      }
      await sendRoomBackDirty(room);
      break;
    }

    case "report_issue":
      await prisma.maintenanceTicket.create({
        data: {
          roomId: id,
          hotelId: session.user.hotelId,
          title: notes || "Issue reported",
          description: `Reported by ${session.user.name}${notes ? `: ${notes}` : ""}`,
          priority: "MEDIUM",
          status: "OPEN",
        },
      });
      await prisma.room.update({
        where: { id },
        data: { status: RoomStatus.MAINTENANCE },
      });
      break;

    case "block_ooo":
      await prisma.room.update({
        where: { id },
        data: { status: RoomStatus.OUT_OF_ORDER, manualLock: true },
      });
      break;

    case "block_room":
      await prisma.room.update({
        where: { id },
        data: {
          status: RoomStatus.OUT_OF_ORDER,
          manualLock: true,
          frontDeskNotes: notes || room.frontDeskNotes || "Blocked by front desk",
        },
      });
      break;

    case "mark_rush":
      await prisma.room.update({
        where: { id },
        data: { isRush: true, priority: Math.max(room.priority, 10) },
      });
      break;

    case "mark_vip":
      await prisma.room.update({
        where: { id },
        data: { isVip: !room.isVip },
      });
      break;

    case "clear_rush":
      await prisma.room.update({
        where: { id },
        data: { isRush: false },
      });
      break;

    case "move_room": {
      if (!targetRoomId) return NextResponse.json({ error: "targetRoomId required" }, { status: 400 });
      const target = await prisma.room.findFirst({
        where: { id: targetRoomId, hotelId: session.user.hotelId },
      });
      if (!target) return NextResponse.json({ error: "Target room not found" }, { status: 404 });

      await prisma.room.update({
        where: { id: target.id },
        data: {
          guestName: room.guestName,
          arrivalDate: room.arrivalDate,
          departureDate: room.departureDate,
          isVip: room.isVip,
          guestNotes: room.guestNotes,
          frontDeskNotes: `Moved from room ${room.number}. ${room.frontDeskNotes || ""}`.trim(),
          status: RoomStatus.OCCUPIED,
          manualLock: true,
        },
      });
      await prisma.room.update({
        where: { id },
        data: {
          guestName: null,
          arrivalDate: null,
          departureDate: null,
          isVip: false,
          isRush: false,
          guestNotes: null,
          frontDeskNotes: `Guest moved to room ${target.number}`,
          status: RoomStatus.VACANT_DIRTY,
          cleaningStatus: CleaningStatus.NOT_STARTED,
          manualLock: true,
        },
      });
      await resetRoomChecklist(id);
      break;
    }

    case "update_notes":
      await prisma.room.update({
        where: { id },
        data: {
          ...(guestNotes !== undefined ? { guestNotes } : {}),
          ...(frontDeskNotes !== undefined ? { frontDeskNotes } : {}),
          manualLock: true,
        },
      });
      break;

    case "report_delay": {
      const extra = Math.max(5, Math.min(180, Number(extraMinutes) || 15));
      const why = String(reason || notes || "Taking longer than normal").trim();
      const delayNote = `Taking longer (+${extra} min): ${why}`;
      await prisma.room.update({
        where: { id },
        data: {
          priority: Math.max(room.priority, 8),
          frontDeskNotes: [room.frontDeskNotes, delayNote].filter(Boolean).join("\n"),
          manualLock: true,
        },
      });
      await prisma.guestRequest.create({
        data: {
          roomId: id,
          hotelId: session.user.hotelId,
          type: "Cleaning delay",
          notes: `${delayNote} — reported by ${session.user.name}`,
          status: "OPEN",
        },
      });
      return NextResponse.json({ success: true, extraMinutes: extra });
    }

    case "assign_housekeeper": {
      if (!canAssignHousekeepers(session.user.role)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      const nextId =
        housekeeperId == null || housekeeperId === "" ? null : String(housekeeperId);
      if (nextId) {
        const hk = await prisma.user.findFirst({
          where: {
            id: nextId,
            hotelId: session.user.hotelId,
            role: { in: CLEANING_STAFF_ROLES },
            active: true,
          },
          select: { id: true, name: true },
        });
        if (!hk) {
          return NextResponse.json({ error: "Housekeeper not found" }, { status: 400 });
        }
      }
      const [assignmentRoom] = await loadAssignmentRooms(session.user.hotelId, [id]);
      const updated = await prisma.room.update({
        where: { id },
        data: {
          housekeeperId: nextId,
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
        include: { housekeeper: { select: { id: true, name: true } } },
      });
      if (assignmentRoom) {
        await recordRoomAssignments({
          hotelId: session.user.hotelId,
          rooms: [assignmentRoom],
          next: {
            housekeeperId: updated.housekeeperId,
            housekeeperName: updated.housekeeper?.name ?? null,
          },
        });
      }
      return NextResponse.json({
        success: true,
        room: {
          id: updated.id,
          housekeeperId: updated.housekeeperId,
          housekeeperName: updated.housekeeper?.name ?? null,
        },
      });
    }

    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }

  return NextResponse.json({ success: true });
}
