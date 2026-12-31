import type { GuestStayStatus, RoomStatus } from "@prisma/client";
import { businessDateKey } from "@/lib/business-day";

const FINISHED = new Set(["CLEAN", "READY_TO_INSPECT"]);
const TEAM_PARTS = new Set(["BEDS", "REST", "BATH"]);

export type ReportCleanSession = {
  id: string;
  roomNumber: string;
  businessDate: Date;
  taskRole: string;
  housekeeperId: string | null;
  housekeeperName: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  durationSeconds: number | null;
  outcome: string | null;
  assignedStatus: RoomStatus | null;
  assignedGuestStatus: GuestStayStatus | null;
};

function roomDayKey(session: { businessDate: Date; roomNumber: string }) {
  return `${businessDateKey(session.businessDate)}:${session.roomNumber}`;
}

function isFinished(session: { outcome: string | null }) {
  return Boolean(session.outcome && FINISHED.has(session.outcome));
}

function isTeamSession(session: { taskRole: string }) {
  return session.taskRole === "TOTAL" || TEAM_PARTS.has(session.taskRole);
}

/**
 * Manager mark-clean after inspection is stored as a 0-second solo clean.
 * The room was already counted when the housekeeper sent it to inspection.
 */
export function isInspectionClose(
  session: ReportCleanSession,
  roomSessions: ReportCleanSession[]
) {
  if (session.taskRole !== "SOLO" || session.outcome !== "CLEAN") return false;
  if ((session.durationSeconds ?? 0) >= 15) return false;
  const closedAt = session.finishedAt ?? session.startedAt;
  return roomSessions.some((other) => {
    if (other.id === session.id || !isFinished(other) || !other.finishedAt) return false;
    if (other.finishedAt > closedAt) return false;
    return other.outcome === "READY_TO_INSPECT" || isTeamSession(other);
  });
}

/** A start-and-finish under this is a tap, not a timed clean. */
export const MIN_TIMED_CLEAN_SECONDS = 120;

function roomCleaningEndedAt(roomSessions: ReportCleanSession[]) {
  const ends = roomSessions
    .filter((session) => {
      if (!isFinished(session) || !session.finishedAt) return false;
      if (isInspectionClose(session, roomSessions)) return false;
      if (session.taskRole === "SOLO" && session.outcome === "CLEAN" && (session.durationSeconds ?? 0) < 15) {
        return false;
      }
      return true;
    })
    .map((session) => session.finishedAt!.getTime());
  if (!ends.length) return null;
  return new Date(Math.max(...ends));
}

/**
 * A team part that was started and never marked done still took time.
 * Count it until the room was sent to inspection or marked clean.
 */
export function creditUnfinishedTeamParts<T extends ReportCleanSession>(sessions: T[]): T[] {
  const byRoomDay = new Map<string, ReportCleanSession[]>();
  for (const session of sessions) {
    const key = roomDayKey(session);
    const list = byRoomDay.get(key) ?? [];
    list.push(session);
    byRoomDay.set(key, list);
  }

  const credited = new Map<string, T>();
  for (const roomSessions of byRoomDay.values()) {
    const endedAt = roomCleaningEndedAt(roomSessions);
    if (!endedAt) continue;
    const finishedRoles = new Set(
      roomSessions
        .filter((session) => TEAM_PARTS.has(session.taskRole) && isFinished(session))
        .map((session) => session.taskRole)
    );
    const roomReady = roomSessions.some(
      (session) => session.outcome === "READY_TO_INSPECT" && !isInspectionClose(session, roomSessions)
    );
    for (const session of roomSessions) {
      if (session.finishedAt || !TEAM_PARTS.has(session.taskRole)) continue;
      if (finishedRoles.has(session.taskRole)) continue;
      if (session.startedAt > endedAt) continue;
      credited.set(session.id, {
        ...session,
        finishedAt: endedAt,
        durationSeconds: Math.max(0, Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000)),
        outcome: roomReady ? "READY_TO_INSPECT" : "CLEAN",
      } as T);
    }
  }

  return sessions.map((session) => credited.get(session.id) ?? session);
}

export function timedRoomCompletions(completions: RoomCleanCompletion[]) {
  return completions.filter((row) => row.durationSeconds >= MIN_TIMED_CLEAN_SECONDS);
}

export function averageTimedCleaningMinutes(completions: RoomCleanCompletion[]) {
  const timed = timedRoomCompletions(completions);
  if (!timed.length) return 0;
  const total = timed.reduce((sum, row) => sum + row.durationSeconds, 0);
  return Math.round(total / timed.length / 60);
}

function latestFinishedParts(parts: ReportCleanSession[]) {
  const latest = new Map<string, ReportCleanSession>();
  const ordered = [...parts].sort(
    (a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0)
  );
  for (const part of ordered) latest.set(part.taskRole, part);
  return [...latest.values()];
}

export type RoomCleanCompletion = {
  key: string;
  roomNumber: string;
  businessDate: Date;
  startedAt: Date;
  finishedAt: Date | null;
  durationSeconds: number;
  outcome: "CLEAN" | "READY_TO_INSPECT";
  sessions: ReportCleanSession[];
};

function teamDuration(parts: ReportCleanSession[], total: ReportCleanSession | undefined) {
  if (total?.durationSeconds != null) return total.durationSeconds;
  return parts.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
}

/** One finished clean per room. Team time is beds + rest + bathroom. */
export function roomCleanCompletions(sessions: ReportCleanSession[]): RoomCleanCompletion[] {
  sessions = creditUnfinishedTeamParts(sessions);
  const byRoomDay = new Map<string, ReportCleanSession[]>();
  for (const session of sessions) {
    const key = roomDayKey(session);
    const list = byRoomDay.get(key) ?? [];
    list.push(session);
    byRoomDay.set(key, list);
  }

  const completions: RoomCleanCompletion[] = [];
  for (const [key, roomSessions] of byRoomDay) {
    const usable = roomSessions.filter(
      (session) => isFinished(session) && !isInspectionClose(session, roomSessions)
    );
    const team = usable.filter((session) => isTeamSession(session));
    const solo = usable.filter((session) => session.taskRole === "SOLO");

    if (team.length) {
      const parts = latestFinishedParts(team.filter((session) => TEAM_PARTS.has(session.taskRole)));
      const totals = team
        .filter((session) => session.taskRole === "TOTAL")
        .sort((a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0));
      const total = totals.at(-1);
      const roomFinished =
        Boolean(total) ||
        parts.some((session) => session.outcome === "READY_TO_INSPECT") ||
        solo.some((session) => session.outcome === "READY_TO_INSPECT" || session.outcome === "CLEAN");
      if (roomFinished && (parts.length || total)) {
        const clockSessions = parts.length ? parts : team;
        const startedAt = clockSessions.reduce(
          (earliest, session) => (session.startedAt < earliest ? session.startedAt : earliest),
          clockSessions[0].startedAt
        );
        const finishedAt = [...parts, ...(total ? [total] : []), ...solo].reduce<Date | null>(
          (latest, session) => {
            if (!session.finishedAt) return latest;
            if (!latest || session.finishedAt > latest) return session.finishedAt;
            return latest;
          },
          null
        );
        completions.push({
          key,
          roomNumber: team[0].roomNumber,
          businessDate: team[0].businessDate,
          startedAt,
          finishedAt,
          durationSeconds: parts.length ? teamDuration(parts, undefined) : teamDuration(parts, total),
          outcome:
            team.some((session) => session.outcome === "READY_TO_INSPECT") ||
            solo.some((session) => session.outcome === "READY_TO_INSPECT")
              ? "READY_TO_INSPECT"
              : "CLEAN",
          sessions: total ? [...parts, total] : parts,
        });
        continue;
      }
    }

    for (const session of solo) {
      completions.push({
        key: `${key}:${session.id}`,
        roomNumber: session.roomNumber,
        businessDate: session.businessDate,
        startedAt: session.startedAt,
        finishedAt: session.finishedAt,
        durationSeconds: session.durationSeconds ?? 0,
        outcome: session.outcome === "READY_TO_INSPECT" ? "READY_TO_INSPECT" : "CLEAN",
        sessions: [session],
      });
    }
  }

  return completions.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
}
