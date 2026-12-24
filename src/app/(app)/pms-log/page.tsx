import Link from "next/link";
import { UserRole } from "@prisma/client";
import { requireAuth } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { prunePmsLogs } from "@/lib/pms/activity-log";
import {
  businessDate,
  businessDateFromKey,
  businessDateKey,
  formatHotelTime,
  periodInstantRange,
} from "@/lib/business-day";

const KEEP_DAYS = 7;

function shiftKey(key: string, days: number) {
  const date = businessDateFromKey(key);
  if (!date) return key;
  date.setUTCDate(date.getUTCDate() + days);
  return businessDateKey(date);
}

export default async function PmsLogPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const session = await requireAuth([
    UserRole.OWNER,
    UserRole.GENERAL_MANAGER,
    UserRole.EXECUTIVE_HOUSEKEEPER,
    UserRole.HEAD_HOUSEKEEPER,
    UserRole.HOUSEKEEPING_MANAGER,
  ]);

  const hotel = await prisma.hotel.findUnique({
    where: { id: session.user.hotelId },
    select: { timezone: true },
  });
  const timeZone = hotel?.timezone || "America/Chicago";
  const today = businessDate(new Date(), timeZone);
  const todayKey = businessDateKey(today);
  const oldestKey = shiftKey(todayKey, -(KEEP_DAYS - 1));

  const params = await searchParams;
  const requested = params.date && businessDateFromKey(params.date) ? params.date : todayKey;
  const dateKey = requested < oldestKey ? oldestKey : requested > todayKey ? todayKey : requested;
  const anchor = businessDateFromKey(dateKey) ?? today;
  const range = periodInstantRange(anchor, "day", timeZone);

  await prunePmsLogs(session.user.hotelId);

  const logs = await prisma.pmsSyncLog.findMany({
    where: {
      hotelId: session.user.hotelId,
      createdAt: { gte: range.start, lt: range.end },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      action: true,
      status: true,
      message: true,
      detail: true,
      createdAt: true,
    },
  });

  const previous = dateKey > oldestKey ? shiftKey(dateKey, -1) : null;
  const next = dateKey < todayKey ? shiftKey(dateKey, 1) : null;
  const label = anchor.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-3xl font-bold">PMS Log</h1>
        <p className="text-muted-foreground">
          What each collect read and what each write did. Logs are kept for 7 hotel days. A new day
          drops the oldest day.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {previous ? (
          <Link
            href={`/pms-log?date=${previous}`}
            className="rounded-xl border border-border bg-card px-3 py-1.5 text-sm font-medium"
          >
            Previous day
          </Link>
        ) : (
          <span className="rounded-xl border border-border px-3 py-1.5 text-sm text-muted-foreground">
            Previous day
          </span>
        )}
        <p className="text-sm font-semibold">{label}</p>
        {next ? (
          <Link
            href={`/pms-log?date=${next}`}
            className="rounded-xl border border-border bg-card px-3 py-1.5 text-sm font-medium"
          >
            Next day
          </Link>
        ) : (
          <span className="rounded-xl border border-border px-3 py-1.5 text-sm text-muted-foreground">
            Next day
          </span>
        )}
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-3 font-semibold">
          {logs.length} event{logs.length === 1 ? "" : "s"}
        </h2>
        {logs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No PMS collect or write was saved for this day.</p>
        ) : (
          <div className="space-y-3">
            {logs.map((log) => (
              <div key={log.id} className="rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{formatHotelTime(log.createdAt, timeZone)}</span>
                  <span
                    className={
                      log.status === "FAILED"
                        ? "rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700"
                        : log.status === "PARTIAL"
                          ? "rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800"
                          : "rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800"
                    }
                  >
                    {log.status}
                  </span>
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {log.action === "PORTAL_WRITE"
                      ? "Write"
                      : log.action === "PORTAL_COLLECT"
                        ? "Collect"
                        : log.action}
                  </span>
                </div>
                {log.message ? <p className="mt-1 text-sm">{log.message}</p> : null}
                {log.detail ? (
                  <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-2 text-xs">
                    {log.detail}
                  </pre>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Room-by-room detail was not saved for this event. New collects and writes will list each room.
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
