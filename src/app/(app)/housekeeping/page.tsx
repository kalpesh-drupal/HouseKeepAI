import { getCleanEstimator } from "@/lib/clean-estimate";
import { requireAuth } from "@/lib/session";
import { getRoomDeskNotes, getRoomsForUser, getRoomsReadyToInspect } from "@/lib/queries";
import { prisma } from "@/lib/prisma";
import Link from "next/link";
import { ChecklistToggle } from "@/components/checklist-toggle";
import { Crown, Zap, Clock } from "lucide-react";
import { canAssignHousekeepers, canInspectRooms, cleaningStaffLabel, CLEANING_STAFF_ROLES, guestStayLabel, isCleaningStaff, ROOM_STATUS_CONFIG } from "@/lib/utils";
import { RoomAssignmentBoard } from "@/components/room-assignment-board";
import { MobileRoomActions } from "@/components/mobile-room-actions";
import { CleaningTimer } from "@/components/cleaning-timer";
import { ReadyToInspectList } from "@/components/ready-to-inspect-list";
import { RoomStayCue } from "@/components/room-stay-cue";
import { activePortalProvider } from "@/lib/pms/active-provider";
import { pmsRoomLabel } from "@/lib/pms/pms-labels";
import { RoomDeskNotes } from "@/components/room-desk-notes";
import { PublicAreaAssignment } from "@/components/public-area-assignment";
import { PublicAreaWork } from "@/components/public-area-work";
import { CartFillWork } from "@/components/cart-fill-work";
import { getCartFillBoard } from "@/lib/cart-fill";
import { listPublicAreas } from "@/lib/public-areas";
import { getHotelCleaningWorkflow } from "@/lib/cleaning-workflow";
import {
  assignmentLabel,
  getHotelCleaningStyle,
  isAssignedToRoom,
  taskRoleForUser,
} from "@/lib/cleaning-style";

export default async function HousekeepingPage() {
  const session = await requireAuth();
  const canAssign = canAssignHousekeepers(session.user.role);
  const canInspect = canInspectRooms(session.user.role);
  const [rooms, housekeepers, readyRooms, pmsProvider, deskNotes, publicAreas, cleaningWorkflow, cleaningStyle, cartFill, estimate] =
    await Promise.all([
    getRoomsForUser(session.user.hotelId, session.user.id, session.user.role),
    canAssign
      ? prisma.user.findMany({
          where: { hotelId: session.user.hotelId, role: { in: CLEANING_STAFF_ROLES }, active: true },
          select: { id: true, name: true, role: true },
          orderBy: [{ role: "asc" }, { name: "asc" }],
        })
      : Promise.resolve([]),
    canInspect ? getRoomsReadyToInspect(session.user.hotelId) : Promise.resolve([]),
    activePortalProvider(session.user.hotelId),
    getRoomDeskNotes(session.user.hotelId),
    listPublicAreas(session.user.hotelId),
    getHotelCleaningWorkflow(session.user.hotelId),
    getHotelCleaningStyle(session.user.hotelId),
    getCartFillBoard(session.user.hotelId, session.user.id),
    getCleanEstimator(session.user.hotelId),
  ]);
  const myRooms =
    session.user.role === "HOUSEKEEPER" || session.user.role === "INSPECTOR"
      ? rooms
      : rooms.filter((room) => isAssignedToRoom(room, session.user.id));
  const myPublicAreas =
    session.user.role === "HOUSEKEEPER" || session.user.role === "INSPECTOR"
      ? publicAreas.filter((area) => area.housekeeperId === session.user.id)
      : publicAreas.filter((area) => area.housekeeperId === session.user.id);
  const housekeeperOptions = housekeepers.map((hk) => ({
    id: hk.id,
    name: hk.name,
    label: cleaningStaffLabel(hk.name, hk.role),
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Housekeeping</h1>
        <p className="text-muted-foreground">
          {session.user.role === "HOUSEKEEPER" || session.user.role === "INSPECTOR"
            ? "Your assigned rooms for today"
            : "Assign rooms to housekeepers, the executive housekeeper, or an inspector, then track cleaning."}
        </p>
      </div>

      {canAssign && (
        <RoomAssignmentBoard
          pmsProvider={pmsProvider}
          cleaningStyle={cleaningStyle}
          rooms={rooms.map((room) => ({
            id: room.id,
            number: room.number,
            type: room.type,
            floor: room.floor,
            status: room.status,
            guestStatus: room.guestStatus,
            housekeeperId: room.housekeeperId,
            housekeeperName: room.housekeeper?.name ?? null,
            bedHousekeeperId: room.bedHousekeeperId,
            bedHousekeeperName: room.bedHousekeeper?.name ?? null,
            restHousekeeperId: room.restHousekeeperId,
            restHousekeeperName: room.restHousekeeper?.name ?? null,
            bathHousekeeperId: room.bathHousekeeperId,
            bathHousekeeperName: room.bathHousekeeper?.name ?? null,
            isVip: room.isVip,
            isRush: room.isRush,
            arrivalDate: room.arrivalDate,
            departureDate: room.departureDate,
            notes: room.frontDeskNotes,
            doNotDisturb: room.doNotDisturb,
          }))}
          housekeepers={housekeeperOptions}
        />
      )}

      {canAssign && (
        <PublicAreaAssignment
          areas={publicAreas.map((area) => ({
            id: area.id,
            name: area.name,
            kind: area.kind,
            status: area.status,
            housekeeperId: area.housekeeperId,
            housekeeperName: area.housekeeper?.name ?? null,
            estimatedMinutes: area.estimatedMinutes,
          }))}
          housekeepers={housekeeperOptions}
        />
      )}

      {canInspect && (
        <section className="space-y-3">
          <div>
            <h2 className="text-xl font-semibold">Ready to inspect</h2>
            <p className="text-sm text-muted-foreground">
              Check rooms other housekeepers marked ready to inspect, then mark them clean.
            </p>
          </div>
          <ReadyToInspectList
            rooms={readyRooms.map((room) => ({
              id: room.id,
              number: room.number,
              type: room.type,
              floor: room.floor,
              housekeeperName: room.housekeeper?.name ?? null,
              href: `/rooms/${room.id}`,
            }))}
          />
        </section>
      )}

      {myRooms.length > 0 && (
        <CartFillWork
          startedAt={cartFill.startedAt}
          finishedCount={cartFill.finishedCount}
          lastDurationSeconds={cartFill.lastDurationSeconds}
        />
      )}

      <PublicAreaWork
        areas={myPublicAreas.map((area) => ({
          id: area.id,
          name: area.name,
          status: area.status,
          estimatedMinutes: area.estimatedMinutes,
          cleaningStartedAt: area.cleaningStartedAt,
        }))}
      />

      {(session.user.role === "HOUSEKEEPER" || session.user.role === "INSPECTOR" || (isCleaningStaff(session.user.role) && myRooms.length > 0)) && (
        myRooms.length === 0 ? (
          <div className="rounded-2xl border border-border bg-card p-12 text-center">
            <p className="text-muted-foreground">
              {myPublicAreas.length > 0 ? "No guest rooms assigned." : "No rooms assigned."}
            </p>
          </div>
        ) : (
        <div className="space-y-6">
          {session.user.role !== "HOUSEKEEPER" && session.user.role !== "INSPECTOR" && (
            <div>
              <h2 className="text-xl font-semibold">Your rooms</h2>
              <p className="text-sm text-muted-foreground">Rooms assigned to you. Start cleaning, then mark them clean or ready to inspect.</p>
            </div>
          )}
          {myRooms.map((room) => {
            const config = ROOM_STATUS_CONFIG[room.status];
            const myRole = taskRoleForUser(room, session.user.id, cleaningStyle);
            return (
              <div key={room.id} className="rounded-2xl border border-border bg-card p-6">
                <div className="mb-4 flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-3">
                      <Link href={`/rooms/${room.id}`} className="flex items-baseline gap-2 text-2xl font-bold hover:text-primary">
                        Room {room.number}
                        {room.type ? (
                          <span className="text-base font-medium text-muted-foreground">{room.type}</span>
                        ) : null}
                        <CleaningTimer
                          startedAt={room.cleaningStartedAt}
                          active={room.status === "CLEANING"}
                        />
                      </Link>
                      <span className={`rounded-full px-2 py-1 text-xs font-medium ${config.bg} ${config.text}`}>
                        HK: {pmsRoomLabel(room.status, room.guestStatus, pmsProvider)}
                      </span>
                      <span className={`rounded-full px-2 py-1 text-xs font-medium ${guestStayLabel(room.guestStatus, room.status).className}`}>
                        {guestStayLabel(room.guestStatus, room.status).label}
                      </span>
                      {myRole === "BEDS" && (
                        <span className="rounded-full bg-sky-100 px-2 py-1 text-xs font-medium text-sky-800">Beds</span>
                      )}
                      {myRole === "REST" && (
                        <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-medium text-violet-800">Rest of room</span>
                      )}
                      {myRole === "BATH" && (
                        <span className="rounded-full bg-teal-100 px-2 py-1 text-xs font-medium text-teal-800">Bathroom</span>
                      )}
                      {room.isVip && <Crown className="h-5 w-5 text-amber-500" />}
                      {room.isRush && <Zap className="h-5 w-5 text-red-500" />}
                      <RoomStayCue
                        roomId={room.id}
                        guestStatus={room.guestStatus}
                        arrivalDate={room.arrivalDate}
                        departureDate={room.departureDate}
                        notes={room.frontDeskNotes}
                        doNotDisturb={room.doNotDisturb}
                        showDnd={session.user.role !== "HOUSEKEEPER" && session.user.role !== "INSPECTOR"}
                      />
                    </div>
                    <div className="mt-2 flex gap-4 text-sm text-muted-foreground">
                      <span>Priority: {room.priority}</span>
                      <span className="flex items-center gap-1"><Clock className="h-4 w-4" /> Est. {estimate(room)} min</span>
                      <span>HK: {assignmentLabel(room)}</span>
                      {room.arrivalDate && <span>Arrival: {new Date(room.arrivalDate).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                    </div>
                  </div>
                </div>

                <RoomDeskNotes notes={deskNotes.filter((note) => note.roomId === room.id)} />

                <div className="space-y-2">
                  <h3 className="font-medium">Checklist</h3>
                  {room.checklistItems.map((item) => (
                    <div key={item.id} className="flex items-center justify-between rounded-lg bg-muted px-4 py-3">
                      <span className="text-sm">{item.label}</span>
                      <ChecklistToggle itemId={item.id} completed={item.completed} needsAttention={item.needsAttention} />
                    </div>
                  ))}
                </div>

                <div className="mt-4 space-y-3">
                  <MobileRoomActions
                    roomId={room.id}
                    status={room.status}
                    cleaningStatus={room.cleaningStatus}
                    cleaningWorkflow={cleaningWorkflow}
                    taskRole={myRole}
                    bedsCompletedAt={room.bedsCompletedAt}
                    restCompletedAt={room.restCompletedAt}
                    bathCompletedAt={room.bathCompletedAt}
                    bedHousekeeperId={room.bedHousekeeperId}
                    restHousekeeperId={room.restHousekeeperId}
                    bathHousekeeperId={room.bathHousekeeperId}
                    guestStatus={room.guestStatus}
                    doNotDisturb={room.doNotDisturb}
                  />
                  <div className="flex flex-wrap gap-2">
                  <Link href={`/rooms/${room.id}`} className="rounded-xl border border-border px-4 py-2 text-sm font-medium hover:bg-muted">
                    Room details / photos
                  </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        )
      )}
    </div>
  );
}
