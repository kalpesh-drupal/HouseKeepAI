import { getCleanEstimator } from "@/lib/clean-estimate";
import { requireAuth } from "@/lib/session";
import { getLatestRoomDeskNotes, getRoomsForUser } from "@/lib/queries";
import Link from "next/link";
import { guestStayLabel, isCleaningStaff, ROOM_STATUS_CONFIG } from "@/lib/utils";
import { MobileRoomActions } from "@/components/mobile-room-actions";
import { CleaningTimer } from "@/components/cleaning-timer";
import { RoomCacheHydrator } from "@/components/room-cache-hydrator";
import { RoomStayCue } from "@/components/room-stay-cue";
import { activePortalProvider } from "@/lib/pms/active-provider";
import { pmsRoomLabel } from "@/lib/pms/pms-labels";
import { RoomDeskNotes } from "@/components/room-desk-notes";
import { RoomDeskNoteFeed } from "@/components/room-desk-note-feed";
import { PublicAreaWork } from "@/components/public-area-work";
import { CartFillWork } from "@/components/cart-fill-work";
import { getCartFillBoard } from "@/lib/cart-fill";
import { listPublicAreas } from "@/lib/public-areas";
import { isDirtyForHousekeeping, isOnInspectionList } from "@/lib/mobile-routes";
import { getHotelCleaningWorkflow } from "@/lib/cleaning-workflow";
import { getHotelCleaningStyle, isAssignedToRoom, taskRoleForUser } from "@/lib/cleaning-style";

export default async function MobileHousekeepingPage() {
  const session = await requireAuth();
  const role = session.user.role;
  const [loadedRooms, pmsProvider, deskNotes, publicAreas, cleaningWorkflow, cleaningStyle, cartFill, estimate] =
    await Promise.all([
    getRoomsForUser(session.user.hotelId, session.user.id, role),
    activePortalProvider(session.user.hotelId),
    getLatestRoomDeskNotes(session.user.hotelId),
    listPublicAreas(session.user.hotelId),
    getHotelCleaningWorkflow(session.user.hotelId),
    getHotelCleaningStyle(session.user.hotelId),
    getCartFillBoard(session.user.hotelId, session.user.id),
    getCleanEstimator(session.user.hotelId),
  ]);
  const rooms = loadedRooms.filter((room) => {
    if (isOnInspectionList(room.status, room.cleaningStatus)) return false;
    if (role === "HOUSEKEEPER" || role === "INSPECTOR") return isAssignedToRoom(room, session.user.id);
    if (role === "EXECUTIVE_HOUSEKEEPER" || role === "HEAD_HOUSEKEEPER" || role === "HOUSEKEEPING_MANAGER") {
      return isDirtyForHousekeeping(room.status, room.cleaningStatus);
    }
    return true;
  });
  const hasAssignedRooms =
    role === "HOUSEKEEPER" || role === "INSPECTOR"
      ? loadedRooms.length > 0
      : loadedRooms.some((room) => isAssignedToRoom(room, session.user.id));
  const myPublicAreas =
    role === "HOUSEKEEPER" || role === "INSPECTOR"
      ? publicAreas.filter((area) => area.housekeeperId === session.user.id)
      : role === "EXECUTIVE_HOUSEKEEPER" || role === "HEAD_HOUSEKEEPER" || role === "HOUSEKEEPING_MANAGER"
        ? publicAreas.filter((area) => area.status !== "CLEAN")
        : publicAreas;
  const visibleNotes =
    role === "HOUSEKEEPER" ||
    role === "INSPECTOR" ||
    role === "EXECUTIVE_HOUSEKEEPER" ||
    role === "HEAD_HOUSEKEEPER" ||
    role === "HOUSEKEEPING_MANAGER"
      ? deskNotes.filter((note) => rooms.some((room) => room.id === note.roomId))
      : deskNotes;
  const heading =
    role === "EXECUTIVE_HOUSEKEEPER" || role === "HEAD_HOUSEKEEPER" || role === "HOUSEKEEPING_MANAGER"
      ? "Dirty rooms"
      : role === "HOUSEKEEPER" || role === "INSPECTOR"
        ? "Your rooms"
        : "Today's Rooms";
  const summary =
    role === "EXECUTIVE_HOUSEKEEPER" || role === "HEAD_HOUSEKEEPER" || role === "HOUSEKEEPING_MANAGER"
      ? `${rooms.length} dirty`
      : role === "HOUSEKEEPER" || role === "INSPECTOR"
        ? `${rooms.length} assigned to you`
        : `${rooms.length} rooms`;

  return (
    <div className="space-y-4">
      <RoomCacheHydrator
        rooms={rooms.map((r) => ({
          id: r.id,
          number: r.number,
          floor: r.floor,
          status: r.status,
          cleaningStatus: r.cleaningStatus,
          priority: r.priority,
          estimatedMinutes: estimate(r),
          isVip: r.isVip,
          isRush: r.isRush,
          checklistItems: r.checklistItems.map((c) => ({
            id: c.id,
            label: c.label,
            completed: c.completed,
          })),
        }))}
      />
      <div>
        <h2 className="text-xl font-bold">{heading}</h2>
        <p className="text-sm text-muted-foreground">{summary}</p>
      </div>

      {hasAssignedRooms && isCleaningStaff(role) && (
        <CartFillWork
          startedAt={cartFill.startedAt}
          finishedCount={cartFill.finishedCount}
          lastDurationSeconds={cartFill.lastDurationSeconds}
        />
      )}

      <RoomDeskNoteFeed notes={visibleNotes} poll />

      <PublicAreaWork
        areas={myPublicAreas.map((area) => ({
          id: area.id,
          name: area.name,
          status: area.status,
          estimatedMinutes: area.estimatedMinutes,
          cleaningStartedAt: area.cleaningStartedAt,
        }))}
      />

      {rooms.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          {role === "EXECUTIVE_HOUSEKEEPER" || role === "HEAD_HOUSEKEEPER" || role === "HOUSEKEEPING_MANAGER"
            ? "No dirty rooms"
            : myPublicAreas.length > 0
              ? "No guest rooms assigned"
              : "No rooms assigned"}
        </div>
      ) : (
        rooms.map((room) => {
          const cfg = ROOM_STATUS_CONFIG[room.status];
          return (
            <div key={room.id} className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex flex-wrap items-baseline gap-2">
                  <Link href={`/m/rooms/${room.id}`} className="flex items-baseline gap-2 text-2xl font-bold">
                    {room.number}
                    {room.type ? (
                      <span className="text-base font-medium text-muted-foreground">{room.type}</span>
                    ) : null}
                    <CleaningTimer
                      startedAt={room.cleaningStartedAt}
                      active={room.status === "CLEANING"}
                    />
                  </Link>
                  <RoomStayCue
                    roomId={room.id}
                    guestStatus={room.guestStatus}
                    arrivalDate={room.arrivalDate}
                    departureDate={room.departureDate}
                    notes={room.frontDeskNotes}
                    doNotDisturb={room.doNotDisturb}
                    showDnd={false}
                  />
                </div>
                <span className={`rounded-full px-2 py-1 text-xs ${cfg.bg} ${cfg.text}`}>
                  HK: {pmsRoomLabel(room.status, room.guestStatus, pmsProvider)}
                </span>
              </div>
              <RoomDeskNotes notes={visibleNotes.filter((note) => note.roomId === room.id)} />
              <p className={`mb-2 inline-block rounded-full px-2 py-1 text-xs font-medium ${guestStayLabel(room.guestStatus, room.status).className}`}>
                {guestStayLabel(room.guestStatus, room.status).label}
              </p>
              <p className="mb-3 text-xs text-muted-foreground">
                {room.type ? `${room.type} · ` : ""}
                Priority {room.priority} · Est. {estimate(room)} min
                {(() => {
                  const role = taskRoleForUser(room, session.user.id, cleaningStyle);
                  if (role === "BEDS") return " · Beds";
                  if (role === "BATH") return " · Bathroom";
                  if (role === "REST") return " · Rest of room";
                  return "";
                })()}
                {room.isVip ? " · VIP" : ""}
                {room.isRush ? " · RUSH" : ""}
              </p>
              <div className="mb-3 grid grid-cols-2 gap-1">
                {room.checklistItems.slice(0, 6).map((item) => (
                  <div key={item.id} className="rounded-lg bg-muted px-2 py-1 text-xs">
                    {item.completed ? "✓" : "○"} {item.label}
                  </div>
                ))}
              </div>
              <MobileRoomActions
                roomId={room.id}
                status={room.status}
                cleaningStatus={room.cleaningStatus}
                cleaningWorkflow={cleaningWorkflow}
                taskRole={taskRoleForUser(room, session.user.id, cleaningStyle)}
                bedsCompletedAt={room.bedsCompletedAt}
                restCompletedAt={room.restCompletedAt}
                bathCompletedAt={room.bathCompletedAt}
                bedHousekeeperId={room.bedHousekeeperId}
                restHousekeeperId={room.restHousekeeperId}
                bathHousekeeperId={room.bathHousekeeperId}
                guestStatus={room.guestStatus}
                doNotDisturb={room.doNotDisturb}
              />
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Link
                  href={`/m/rooms/${room.id}?do=issue`}
                  className="rounded-xl border border-border px-3 py-2 text-center text-xs font-medium"
                >
                  Report issue
                </Link>
                <Link
                  href={`/m/rooms/${room.id}?do=lost-found`}
                  className="rounded-xl border border-border px-3 py-2 text-center text-xs font-medium"
                >
                  Lost &amp; found
                </Link>
                <Link
                  href={`/m/rooms/${room.id}?do=linen`}
                  className="rounded-xl border border-border px-3 py-2 text-center text-xs font-medium"
                >
                  Pickup linen
                </Link>
                <Link
                  href={`/m/rooms/${room.id}?do=amenities`}
                  className="rounded-xl border border-border px-3 py-2 text-center text-xs font-medium"
                >
                  Amenities
                </Link>
                <Link
                  href={`/m/rooms/${room.id}?do=delay`}
                  className="col-span-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs font-medium text-amber-900"
                >
                  Taking longer than normal
                </Link>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
