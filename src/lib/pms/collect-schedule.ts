import { hotelTimezone } from "@/lib/business-day";

/**
 * Automatic portal collects follow each hotel's sync interval from 6:00 AM to
 * 6:00 PM hotel time. Overnight they run once at each of these times.
 */
export const DAY_START_HOUR = 6;
export const DAY_END_HOUR = 18;
/** 10:00 PM, then 3:15 AM so the second run follows the 3:00 AM night audit. */
const NIGHT_RUNS = [
  { hour: 22, minute: 0 },
  { hour: 3, minute: 15 },
];

/** A failed overnight collect is retried a few times, then waits for the next run. */
export const NIGHT_MAX_ATTEMPTS = 3;
export const NIGHT_RETRY_MS = 10 * 60 * 1000;

export const COLLECT_SCHEDULE_LABEL =
  "Automatic sync follows the sync interval from 6 AM to 6 PM hotel time. Overnight it runs at 10 PM and 3:15 AM.";

function wallClock(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

function offsetMs(date: Date, timeZone: string) {
  const w = wallClock(date, timeZone);
  const whole = Math.floor(date.getTime() / 1000) * 1000;
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - whole;
}

function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetMs(new Date(guess), timeZone);
  // Second pass settles the offset on daylight-saving change days.
  return new Date(guess - offsetMs(new Date(first), timeZone));
}

export type NightWindow = {
  /** 6:00 PM that opened this night. */
  start: Date;
  /** Latest scheduled overnight run that has arrived, or null before 10:00 PM. */
  slot: Date | null;
};

/** Null during daytime hours. */
export function nightWindow(now: Date, timezone?: string | null): NightWindow | null {
  const zone = hotelTimezone(timezone);
  const w = wallClock(now, zone);
  if (w.hour >= DAY_START_HOUR && w.hour < DAY_END_HOUR) return null;

  const eveningDay = w.hour >= DAY_END_HOUR ? w.day : w.day - 1;
  const start = zonedInstant(w.year, w.month, eveningDay, DAY_END_HOUR, 0, zone);
  let slot: Date | null = null;
  for (const run of NIGHT_RUNS) {
    const day = run.hour >= DAY_END_HOUR ? eveningDay : eveningDay + 1;
    const at = zonedInstant(w.year, w.month, day, run.hour, run.minute, zone);
    if (at <= now && (!slot || at > slot)) slot = at;
  }
  return { start, slot };
}

export function intervalElapsed(lastSyncAt: Date | null, syncIntervalMinutes: number, now: Date) {
  const intervalMs = Math.max(1, syncIntervalMinutes || 10) * 60 * 1000;
  return !lastSyncAt || now.getTime() - lastSyncAt.getTime() >= intervalMs;
}

/**
 * The overnight run still owed, or null. A connection that has never synced
 * gets its first collect as soon as the night is open.
 */
export function pendingNightRun(night: NightWindow, lastSyncAt: Date | null) {
  if (!lastSyncAt) return night.slot ?? night.start;
  return night.slot && lastSyncAt < night.slot ? night.slot : null;
}

export function nightAttemptAllowed(failures: Date[], now: Date) {
  if (!failures.length) return true;
  if (failures.length >= NIGHT_MAX_ATTEMPTS) return false;
  const latest = Math.max(...failures.map((f) => f.getTime()));
  return now.getTime() - latest >= NIGHT_RETRY_MS;
}
