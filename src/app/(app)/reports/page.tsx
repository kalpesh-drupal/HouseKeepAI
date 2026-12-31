import { requireAuth } from "@/lib/session";
import { getReportData, getRoomCleanHistory } from "@/lib/queries";
import { ExportButtons } from "@/components/export-buttons";
import { RoomStatus, UserRole } from "@prisma/client";
import { StatCard } from "@/components/stat-card";
import { GUEST_STAY_CONFIG, ROOM_STATUS_CONFIG } from "@/lib/utils";
import { activePortalProvider } from "@/lib/pms/active-provider";
import { pmsRoomLabel, pmsStatusLabel, type PortalPms } from "@/lib/pms/pms-labels";
import { formatDuration } from "@/lib/business-day";
import { PUBLIC_AREA_STATUS_CONFIG } from "@/lib/public-areas";
import Link from "next/link";

type Period = "day" | "month" | "year";
type RoomPeriod = "week" | "month" | "year";

function statusLabel(status: string, provider: PortalPms, guestStatus?: string | null) {
  const key = status as RoomStatus;
  if (!ROOM_STATUS_CONFIG[key]) return status;
  return guestStatus === undefined ? pmsStatusLabel(key, provider) : pmsRoomLabel(key, guestStatus, provider);
}

function guestLabel(status: string) {
  return GUEST_STAY_CONFIG[status as keyof typeof GUEST_STAY_CONFIG]?.label ?? status;
}

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    date?: string;
    employee?: string;
    room?: string;
    roomPeriod?: string;
  }>;
}) {
  const session = await requireAuth([
    UserRole.OWNER,
    UserRole.GENERAL_MANAGER,
    UserRole.EXECUTIVE_HOUSEKEEPER,
    UserRole.HEAD_HOUSEKEEPER,
    UserRole.HOUSEKEEPING_MANAGER,
    UserRole.FRONT_DESK,
  ]);
  const params = await searchParams;
  const period: Period = params.period === "month" || params.period === "year" ? params.period : "day";
  const roomQuery = (params.room || "").trim();
  const roomPeriod: RoomPeriod =
    params.roomPeriod === "year" || params.roomPeriod === "week" ? params.roomPeriod : "month";
  const [data, pmsProvider, roomHistory] = await Promise.all([
    getReportData(session.user.hotelId, {
      period,
      date: params.date,
      employeeId: params.employee,
    }),
    activePortalProvider(session.user.hotelId),
    roomQuery
      ? getRoomCleanHistory(session.user.hotelId, {
          room: roomQuery,
          period: roomPeriod,
          date: params.date,
        })
      : Promise.resolve(null),
  ]);

  const periods: { key: Period; label: string }[] = [
    { key: "day", label: "Day" },
    { key: "month", label: "Month" },
    { key: "year", label: "Year" },
  ];

  const query = (nextPeriod: Period) => {
    const search = new URLSearchParams({ period: nextPeriod, date: data.date });
    if (data.employeeId) search.set("employee", data.employeeId);
    if (roomQuery) {
      search.set("room", roomQuery);
      search.set("roomPeriod", roomPeriod);
    }
    return `/reports?${search.toString()}`;
  };

  const employeeRoomsQuery = (id: string) => {
    const search = new URLSearchParams({ period: "day", date: data.date, employee: id });
    return `/reports?${search.toString()}#cleaned-rooms`;
  };

  const selectedEmployeeName =
    data.employees.find((employee) => employee.id === data.employeeId)?.name ||
    data.employeeRows.find((row) => row.id === data.employeeId)?.name ||
    "";

  const roomSearchQuery = (nextPeriod: RoomPeriod) => {
    const search = new URLSearchParams({
      period,
      date: data.date,
      room: roomQuery,
      roomPeriod: nextPeriod,
    });
    if (data.employeeId) search.set("employee", data.employeeId);
    return `/reports?${search.toString()}`;
  };

  const roomPeriods: { key: RoomPeriod; label: string }[] = [
    { key: "week", label: "7 days" },
    { key: "month", label: "Month" },
    { key: "year", label: "Year" },
  ];

  const exportRows: Record<string, string | number>[] = [
    {
      Type: "Stay",
      Date: data.label,
      Name: "Checkouts",
      Detail: period === "day" ? "Rooms checked out" : "Checked-out room-days",
      Minutes: data.stayCounts.checkouts,
      Average: "",
    },
    {
      Type: "Stay",
      Date: data.label,
      Name: "Departing",
      Detail: period === "day" ? "Guests leaving today" : "Departing room-days",
      Minutes: data.stayCounts.departing,
      Average: "",
    },
    {
      Type: "Stay",
      Date: data.label,
      Name: "Stay over",
      Detail: period === "day" ? "Guests staying on" : "Stayover room-days",
      Minutes: data.stayCounts.stayovers,
      Average: "",
    },
    ...data.employeeRows.map((row) => ({
      Type: "Employee",
      Date: data.label,
      Name: row.name,
      Detail: `${row.rooms} rooms cleaned`,
      Minutes: row.totalMinutes,
      Average: row.avgMinutes,
    })),
    ...data.cleaningTimingRows.map((row) => ({
      Type: row.kind === "public" ? "Public clean" : row.kind === "cart" ? "Cart fill" : "Room clean",
      Date: row.date,
      Name: `${row.label} · ${row.housekeeperName}`,
      Detail: `${row.outcomeLabel}${row.assignmentStatusLabel ? ` · ${row.assignmentStatusLabel}` : ""}${row.assignedLabel ? ` · assigned ${row.assignedLabel}` : ""} · start ${row.startedLabel} · finish ${row.finishedLabel}`,
      Minutes: row.durationSeconds != null ? Math.round(row.durationSeconds / 60) : "",
      Average: "",
    })),
    ...data.roomRows.map((row) => ({
      Type: "Room",
      Date: row.date,
      Name: row.roomNumber,
      Detail: `${statusLabel(row.status, pmsProvider, row.guestStatus)} / ${guestLabel(row.guestStatus)}${row.assignmentStatusLabel ? ` / assigned as ${row.assignmentStatusLabel}` : ""}${row.doNotDisturb ? " / DND" : ""}`,
      Minutes: "",
      Average: row.assignedLabel || row.housekeeperName || "",
    })),
    ...(roomHistory?.rows.map((row) => ({
      Type: "Room search",
      Date: row.date,
      Name: `Room ${roomHistory.roomNumber}`,
      Detail: `${row.outcomeLabel}${row.assignmentStatusLabel ? ` · ${row.assignmentStatusLabel}` : ""} · cleaned by ${row.cleanedBy}${row.assignedLabel ? ` · assigned ${row.assignedLabel}` : ""} · beds ${row.bedsDurationLabel} · rest ${row.restDurationLabel} · bath ${row.bathDurationLabel} · total ${row.totalDurationLabel}`,
      Minutes: "",
      Average: row.totalDurationLabel,
    })) ?? []),
    ...data.publicAreaRows.map((row) => ({
      Type: "Public area",
      Date: row.date,
      Name: row.name,
      Detail: PUBLIC_AREA_STATUS_CONFIG[row.status as keyof typeof PUBLIC_AREA_STATUS_CONFIG]?.label ?? row.status,
      Minutes: "",
      Average: row.housekeeperName || "",
    })),
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Reports</h1>
          <p className="text-muted-foreground">
            {data.label}
            {data.dayIsOpen ? " · today is still open and will be saved at 3:00 AM" : ""}
          </p>
        </div>
        <ExportButtons filename={`housekeepai-report-${period}-${data.date}`} rows={exportRows} />
      </div>

      <div className="flex flex-wrap items-end gap-3">
        {periods.map((item) => (
          <Link
            key={item.key}
            href={query(item.key)}
            className={`rounded-xl px-4 py-2 text-sm font-medium transition ${
              period === item.key ? "bg-primary text-white" : "border border-border bg-card hover:bg-muted"
            }`}
          >
            {item.label}
          </Link>
        ))}
        <form className="flex flex-wrap items-end gap-2" method="get">
          <input type="hidden" name="period" value={period} />
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">Date</span>
            <input
              type="date"
              name="date"
              defaultValue={data.date}
              className="rounded-xl border border-border px-3 py-2"
            />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">Employee</span>
            <select
              key={data.employeeId || "all"}
              name="employee"
              defaultValue={data.employeeId}
              className="rounded-xl border border-border px-3 py-2"
            >
              <option value="">All employees</option>
              {data.employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}
                </option>
              ))}
            </select>
          </label>
          {roomQuery ? <input type="hidden" name="room" value={roomQuery} /> : null}
          {roomQuery ? <input type="hidden" name="roomPeriod" value={roomPeriod} /> : null}
          <button type="submit" className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white">
            Apply
          </button>
        </form>
      </div>

      <div className="rounded-2xl border border-border bg-card p-6">
        <h2 className="mb-1 font-semibold">Search by room</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Type a room number and search to see how many times it was cleaned, the status at assignment, and who cleaned it.
        </p>
        <form className="flex flex-wrap items-end gap-2" method="get">
          <input type="hidden" name="period" value={period} />
          <input type="hidden" name="date" value={data.date} />
          {data.employeeId ? <input type="hidden" name="employee" value={data.employeeId} /> : null}
          <input type="hidden" name="roomPeriod" value={roomPeriod} />
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">Room number</span>
            <input
              type="text"
              name="room"
              defaultValue={roomQuery}
              placeholder="107"
              className="rounded-xl border border-border px-3 py-2"
            />
          </label>
          <button type="submit" className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white">
            Search
          </button>
        </form>

        {roomHistory ? (
          <div className="mt-6">
            <div className="mb-4 flex flex-wrap gap-2">
              {roomPeriods.map((item) => (
                <Link
                  key={item.key}
                  href={roomSearchQuery(item.key)}
                  className={`rounded-xl px-4 py-2 text-sm font-medium transition ${
                    roomPeriod === item.key
                      ? "bg-primary text-white"
                      : "border border-border bg-card hover:bg-muted"
                  }`}
                >
                  {item.label}
                </Link>
              ))}
            </div>
            {!roomHistory.found ? (
              <p className="text-sm text-muted-foreground">
                No room {roomHistory.roomNumber || roomQuery} at this hotel.
              </p>
            ) : (
              <>
                <p className="mb-4 text-sm">
                  Room {roomHistory.roomNumber} was cleaned{" "}
                  <span className="font-semibold">{roomHistory.cleanCount}</span>{" "}
                  {roomHistory.cleanCount === 1 ? "time" : "times"} · {roomHistory.label}
                </p>
                {roomHistory.rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No finished cleans for this room in that period.
                  </p>
                ) : (
                  <div className="max-h-[28rem] overflow-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-card text-muted-foreground">
                        <tr>
                          <th className="py-2 pr-4 font-medium">Date</th>
                          <th className="py-2 pr-4 font-medium">When assigned</th>
                          <th className="py-2 pr-4 font-medium">Assigned to</th>
                          <th className="py-2 pr-4 font-medium">Cleaned by</th>
                          <th className="py-2 pr-4 font-medium">Started</th>
                          <th className="py-2 pr-4 font-medium">Finished</th>
                          <th className="py-2 pr-4 font-medium">Result</th>
                          <th className="py-2 pr-4 font-medium">Beds</th>
                          <th className="py-2 pr-4 font-medium">Rest</th>
                          <th className="py-2 pr-4 font-medium">Bath</th>
                          <th className="py-2 font-medium">Room total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {roomHistory.rows.map((row, index) => (
                          <tr key={`${row.date}-${row.startedLabel}-${index}`} className="border-t border-border">
                            <td className="py-2 pr-4 font-medium">{row.date}</td>
                            <td className="py-2 pr-4">{row.assignmentStatusLabel || "—"}</td>
                            <td className="py-2 pr-4">{row.assignedLabel || "—"}</td>
                            <td className="py-2 pr-4">{row.cleanedBy}</td>
                            <td className="py-2 pr-4">{row.startedLabel}</td>
                            <td className="py-2 pr-4">{row.finishedLabel}</td>
                            <td className="py-2 pr-4">{row.outcomeLabel}</td>
                            <td className="py-2 pr-4">{row.bedsDurationLabel}</td>
                            <td className="py-2 pr-4">{row.restDurationLabel}</td>
                            <td className="py-2 pr-4">{row.bathDurationLabel}</td>
                            <td className="py-2">{row.totalDurationLabel}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title={period === "day" ? "Rooms" : "Room-days"}
          value={data.roomCount}
          subtitle={data.statusCounts.map((item) => `${item.count} ${statusLabel(item.status, pmsProvider)}`).join(" · ") || "No rooms saved"}
        />
        <StatCard title="Cleans finished" value={data.cleansFinished} subtitle="One count per room. Inspection approval does not add another." variant="success" />
        <StatCard title="Avg cleaning time" value={`${data.avgCleaningTime}m`} subtitle="Timed rooms only. Team total adds beds, rest, and bathroom." />
        <StatCard
          title="Inspection score"
          value={`${data.inspectionScores.avgScore}%`}
          subtitle={`${data.inspectionScores.approved} approved · ${data.inspectionScores.rejected} rejected`}
          variant="info"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          title="Checkouts"
          value={data.stayCounts.checkouts}
          subtitle={period === "day" ? "Rooms checked out" : "Checked-out room-days"}
        />
        <StatCard
          title="Departing"
          value={data.stayCounts.departing}
          subtitle={period === "day" ? "Guests leaving today" : "Departing room-days"}
          variant="warning"
        />
        <StatCard
          title="Stay over"
          value={data.stayCounts.stayovers}
          subtitle={period === "day" ? "Guests staying on" : "Stayover room-days"}
          variant="info"
        />
      </div>

      <div className="rounded-2xl border border-border bg-card p-6">
        <h2 className="mb-1 font-semibold">Cleaning time by employee</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Each room still records start cleaning through mark clean or ready to inspect.
          Total time runs from cart fill start to the last room finish that day, then average divides that time by rooms cleaned.
        </p>
        {data.employeeRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No housekeepers in this hotel.</p>
        ) : (
          <div className="overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Employee</th>
                  <th className="py-2 pr-4 font-medium">Rooms</th>
                  <th className="py-2 pr-4 font-medium">Total time</th>
                  <th className="py-2 pr-4 font-medium">Average</th>
                  <th className="py-2 font-medium">Unfinished at day close</th>
                </tr>
              </thead>
              <tbody>
                {data.employeeRows.map((row) => (
                  <tr key={row.id} className="border-t border-border">
                    <td className="py-2 pr-4">
                      {row.id !== "unassigned" ? (
                        <Link href={employeeRoomsQuery(row.id)} className="font-medium text-primary hover:underline">
                          {row.name}
                        </Link>
                      ) : (
                        row.name
                      )}
                    </td>
                    <td className="py-2 pr-4">{row.rooms}</td>
                    <td className="py-2 pr-4">{formatDuration(row.totalSeconds)}</td>
                    <td className="py-2 pr-4">{row.avgMinutes}m</td>
                    <td className="py-2">{row.unfinished}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data.employeeId ? (
        <div id="cleaned-rooms" className="rounded-2xl border border-border bg-card p-6">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="mb-1 font-semibold">
                Rooms cleaned by {selectedEmployeeName || "this housekeeper"}
              </h2>
              <p className="text-sm text-muted-foreground">
                Rooms this housekeeper marked clean or ready to inspect on {data.label}.
              </p>
            </div>
            <Link
              href={`/reports?period=day&date=${data.date}`}
              className="rounded-xl border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              All employees
            </Link>
          </div>
          {data.cleanedRoomRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No rooms cleaned by this housekeeper on this day.</p>
          ) : (
            <div className="max-h-[32rem] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Room</th>
                    <th className="py-2 pr-4 font-medium">When assigned</th>
                    <th className="py-2 pr-4 font-medium">Started</th>
                    <th className="py-2 pr-4 font-medium">Finished</th>
                    <th className="py-2 pr-4 font-medium">Result</th>
                    <th className="py-2 font-medium">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.cleanedRoomRows.map((row, index) => (
                    <tr key={`${row.date}-${row.roomNumber}-${row.startedLabel}-${index}`} className="border-t border-border">
                      <td className="py-2 pr-4 font-medium">{row.roomNumber}</td>
                      <td className="py-2 pr-4">{row.assignmentStatusLabel || "—"}</td>
                      <td className="py-2 pr-4">{row.startedLabel}</td>
                      <td className="py-2 pr-4">{row.finishedLabel}</td>
                      <td className="py-2 pr-4">{row.outcomeLabel}</td>
                      <td className="py-2">{row.durationLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      <div className="rounded-2xl border border-border bg-card p-6">
        <h2 className="mb-1 font-semibold">Cleaning times by housekeeper</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Start cleaning and finish times (marked clean or ready to inspect) in the hotel timezone.
          Cart fill start and finish are listed here. Employee total time uses cart fill start through the last room finish.
          Team cleans list beds, rest, and bathroom separately. The room total adds those times, including a part that was started and left unfinished when the room was marked ready. A room marked ready in a few seconds is not used in the average. Marking the room clean after inspection does not add another room. Employee total time is first start through last finish, so it includes time between rooms.
          When assigned shows stayover, checked out, or vacant dirty from the time the room was given out.
          If the room was moved or dropped, Assigned to shows the first housekeeper and the new one.
          Filter by employee above to focus on one housekeeper.
        </p>
        {data.cleaningTimingRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No cleaning sessions in this period. Times appear after housekeepers click Start cleaning.
          </p>
        ) : (
          <div className="max-h-[36rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-card text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Housekeeper</th>
                  <th className="py-2 pr-4 font-medium">Room / area</th>
                  <th className="py-2 pr-4 font-medium">When assigned</th>
                  <th className="py-2 pr-4 font-medium">Assigned to</th>
                  <th className="py-2 pr-4 font-medium">Started</th>
                  <th className="py-2 pr-4 font-medium">Finished</th>
                  <th className="py-2 pr-4 font-medium">Result</th>
                  <th className="py-2 font-medium">Duration</th>
                </tr>
              </thead>
              <tbody>
                {data.cleaningTimingRows.map((row, index) => (
                  <tr
                    key={`${row.kind}-${row.label}-${row.startedAt.toISOString()}-${index}`}
                    className="border-t border-border"
                  >
                    <td className="py-2 pr-4 font-medium">{row.housekeeperName}</td>
                    <td className="py-2 pr-4">
                      {row.kind === "public" || row.kind === "cart" ? row.label : `Room ${row.label}`}
                    </td>
                    <td className="py-2 pr-4">{row.assignmentStatusLabel || "—"}</td>
                    <td className="py-2 pr-4">{row.assignedLabel || row.housekeeperName}</td>
                    <td className="py-2 pr-4">{row.startedLabel}</td>
                    <td className="py-2 pr-4">{row.finishedLabel}</td>
                    <td className="py-2 pr-4">{row.outcomeLabel}</td>
                    <td className="py-2">{row.durationLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {period === "day" && (
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-1 font-semibold">Room status</h2>
          <p className="mb-4 text-sm text-muted-foreground">
            {data.dayIsOpen
              ? "Live board for today. When assigned is the stay and dirty/clean status at assignment. Assigned to keeps the first housekeeper and anyone the room was moved to."
              : "Saved at the 3:00 AM day close. When assigned is the stay and status at assignment. Assigned to keeps the first housekeeper and anyone the room was moved to."}
          </p>
          {data.roomRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No room record for this day.</p>
          ) : (
            <div className="max-h-[32rem] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Room</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 pr-4 font-medium">Guest</th>
                    <th className="py-2 pr-4 font-medium">When assigned</th>
                    <th className="py-2 pr-4 font-medium">Assigned to</th>
                    <th className="py-2 pr-4 font-medium">Cleaned by</th>
                    <th className="py-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {data.roomRows.map((row) => (
                    <tr key={`${row.date}-${row.roomNumber}`} className="border-t border-border">
                      <td className="py-2 pr-4 font-medium">{row.roomNumber}</td>
                      <td className="py-2 pr-4">
                        {statusLabel(row.status, pmsProvider, row.guestStatus)}
                        {row.doNotDisturb ? " · DND" : ""}
                      </td>
                      <td className="py-2 pr-4">{guestLabel(row.guestStatus)}</td>
                      <td className="py-2 pr-4">{row.assignmentStatusLabel || "—"}</td>
                      <td className="py-2 pr-4">{row.assignedLabel || "—"}</td>
                      <td className="py-2 pr-4">{row.housekeeperName || "—"}</td>
                      <td className="py-2 text-muted-foreground">{row.notes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {period === "day" && (
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-1 font-semibold">Public areas</h2>
          <p className="mb-4 text-sm text-muted-foreground">
            Who cleaned each public area that day (from finished cleans).
          </p>
          {data.publicAreaRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No public area record for this day.</p>
          ) : (
            <div className="max-h-[24rem] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Area</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 pr-4 font-medium">Cleaned by</th>
                    <th className="py-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {data.publicAreaRows.map((row) => (
                    <tr key={`${row.date}-${row.name}`} className="border-t border-border">
                      <td className="py-2 pr-4 font-medium">{row.name}</td>
                      <td className="py-2 pr-4">
                        {PUBLIC_AREA_STATUS_CONFIG[row.status as keyof typeof PUBLIC_AREA_STATUS_CONFIG]?.label ??
                          row.status}
                      </td>
                      <td className="py-2 pr-4">{row.housekeeperName || "—"}</td>
                      <td className="py-2 text-muted-foreground">{row.notes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">Guest requests</h2>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span>Open</span>
              <span className="font-medium">{data.guestRequests.open}</span>
            </div>
            <div className="flex justify-between">
              <span>Assigned</span>
              <span className="font-medium">{data.guestRequests.assigned}</span>
            </div>
            <div className="flex justify-between">
              <span>Completed</span>
              <span className="font-medium">{data.guestRequests.completed}</span>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">Lost & found</h2>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span>Stored</span>
              <span className="font-medium">{data.lostFound.stored}</span>
            </div>
            <div className="flex justify-between">
              <span>Claimed</span>
              <span className="font-medium">{data.lostFound.claimed}</span>
            </div>
            <div className="flex justify-between">
              <span>Disposed</span>
              <span className="font-medium">{data.lostFound.disposed}</span>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">Maintenance</h2>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span>Open</span>
              <span className="font-medium">{data.maintenance.open}</span>
            </div>
            <div className="flex justify-between">
              <span>Completed</span>
              <span className="font-medium">{data.maintenance.completed}</span>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">Laundry</h2>
          <div className="space-y-1">
            {data.laundry.length === 0 ? (
              <p className="text-sm text-muted-foreground">No laundry updated in this period.</p>
            ) : (
              data.laundry.map((batch, index) => (
                <div key={`${batch.itemType}-${index}`} className="flex justify-between text-sm">
                  <span>{batch.itemType}</span>
                  <span className="text-muted-foreground">
                    {batch.status} · {batch.quantity}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
