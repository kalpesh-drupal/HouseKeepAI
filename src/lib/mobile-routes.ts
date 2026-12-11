import { CleaningStatus, RoomStatus } from "@prisma/client";

export const MOBILE_BREAKPOINT_PX = 900;

export function isMobileViewport(width = typeof window !== "undefined" ? window.innerWidth : 1024) {
  return width < MOBILE_BREAKPOINT_PX;
}

/** Map desktop app paths to mobile (/m) equivalents. */
export function desktopPathToMobile(pathname: string): string | null {
  if (pathname.startsWith("/m") || pathname.startsWith("/login") || pathname.startsWith("/onboarding")) {
    return null;
  }
  const routes: Record<string, string> = {
    "/dashboard": "/m",
    "/housekeeping": "/m/housekeeping",
    "/maintenance": "/m/maintenance",
    "/inspection": "/m/inspection",
    "/lost-found": "/m/lost-found",
    "/messages": "/m/messages",
    "/account": "/m/account",
  };
  if (routes[pathname]) return routes[pathname];
  const roomMatch = pathname.match(/^\/rooms\/([^/]+)$/);
  if (roomMatch) return `/m/rooms/${roomMatch[1]}`;
  return null;
}

/** Room is on the inspection list, not the housekeeping work list. */
export function isOnInspectionList(status: RoomStatus, cleaningStatus: CleaningStatus) {
  return status === RoomStatus.READY_TO_INSPECT || cleaningStatus === CleaningStatus.NEEDS_INSPECTION;
}

export function canStartCleaning(
  status: RoomStatus,
  cleaningStatus: CleaningStatus,
  options?: { allowWhileCleaning?: boolean }
) {
  if (isOnInspectionList(status, cleaningStatus)) return false;
  if (
    status === RoomStatus.VACANT_CLEAN ||
    status === RoomStatus.INSPECTED ||
    status === RoomStatus.OCCUPIED ||
    status === RoomStatus.MAINTENANCE ||
    status === RoomStatus.OUT_OF_INVENTORY
  ) {
    return false;
  }
  // Team mode: second person can still Start after the first already put the room in CLEANING.
  if (options?.allowWhileCleaning) {
    return (
      status === RoomStatus.VACANT_DIRTY ||
      status === RoomStatus.CLEANING ||
      status === RoomStatus.OUT_OF_ORDER ||
      cleaningStatus === CleaningStatus.NOT_STARTED ||
      cleaningStatus === CleaningStatus.IN_PROGRESS ||
      cleaningStatus === CleaningStatus.INSPECTION_FAILED
    );
  }
  if (status === RoomStatus.CLEANING || cleaningStatus === CleaningStatus.IN_PROGRESS) return false;
  return (
    status === RoomStatus.VACANT_DIRTY ||
    status === RoomStatus.OUT_OF_ORDER ||
    cleaningStatus === CleaningStatus.NOT_STARTED ||
    cleaningStatus === CleaningStatus.INSPECTION_FAILED
  );
}

export function canFinishCleaning(status: RoomStatus, cleaningStatus: CleaningStatus) {
  return status === RoomStatus.CLEANING || cleaningStatus === CleaningStatus.IN_PROGRESS;
}

/** Vacant dirty or currently being cleaned, and not already sent for inspection. */
export function isDirtyForHousekeeping(status: RoomStatus, cleaningStatus: CleaningStatus) {
  if (isOnInspectionList(status, cleaningStatus)) return false;
  return status === RoomStatus.VACANT_DIRTY || status === RoomStatus.CLEANING;
}

/**
 * Housekeepers can mark clean / ready to inspect only after Start cleaning
 * (room is CLEANING / IN_PROGRESS). Front desk can still force status elsewhere.
 */
export function canChooseCleanOutcome(status: RoomStatus, cleaningStatus: CleaningStatus) {
  if (
    status === RoomStatus.READY_TO_INSPECT ||
    status === RoomStatus.VACANT_CLEAN ||
    status === RoomStatus.INSPECTED ||
    status === RoomStatus.OCCUPIED ||
    status === RoomStatus.MAINTENANCE ||
    status === RoomStatus.OUT_OF_INVENTORY
  ) {
    return false;
  }
  return canFinishCleaning(status, cleaningStatus);
}
