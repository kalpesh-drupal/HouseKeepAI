import { requireAuth } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getDashboardStats } from "@/lib/queries";
import { buildAiInsights } from "@/lib/ai";
import { StatCard } from "@/components/stat-card";
import { ChartCard, CleaningProgressChart, MaintenanceChart, RoomStatusChart, MetricChart } from "@/components/charts";
import {
  Users,
  LogIn,
  LogOut,
  Sparkles,
  CheckCircle,
  Ban,
  Wrench,
  ClipboardCheck,
  Zap,
  Crown,
  MessageSquare,
  Bot,
  Upload,
  BedDouble,
  DollarSign,
  Home,
  DoorOpen,
} from "lucide-react";
import { ROLE_LABELS, canAccessNav, canAssignHousekeepers, CLEANING_STAFF_ROLES, cleaningStaffLabel } from "@/lib/utils";
import { formatFlashCollectedAt } from "@/lib/pms/flash-stats";
import { activePortalProvider } from "@/lib/pms/active-provider";
import { pmsChartName, pmsFilterLabel, pmsPortalName, type PortalPms } from "@/lib/pms/pms-labels";
import { HkUploadForm } from "@/components/hk-upload-form";
import Link from "next/link";
import { UserRole } from "@prisma/client";

function flashValue(value: number | null | undefined, suffix = "") {
  if (value == null || Number.isNaN(value)) return "—";
  return `${value}${suffix}`;
}

export default async function DashboardPage() {
  const session = await requireAuth();
  const [stats, ai, portal, hotel, roomCount, housekeepers] = await Promise.all([
    getDashboardStats(session.user.hotelId),
    buildAiInsights(session.user.hotelId),
    activePortalProvider(session.user.hotelId),
    prisma.hotel.findUnique({
      where: { id: session.user.hotelId },
      select: { timezone: true, reportPms: true },
    }),
    prisma.room.count({ where: { hotelId: session.user.hotelId } }),
    prisma.user.findMany({
      where: { hotelId: session.user.hotelId, role: { in: CLEANING_STAFF_ROLES }, active: true },
      select: { id: true, name: true, email: true, role: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    }),
  ]);

  const canImport = (
    [
      UserRole.OWNER,
      UserRole.GENERAL_MANAGER,
      UserRole.EXECUTIVE_HOUSEKEEPER,
      UserRole.HEAD_HOUSEKEEPER,
      UserRole.HOUSEKEEPING_MANAGER,
      UserRole.FRONT_DESK,
    ] as UserRole[]
  ).includes(session.user.role);
  const canOpenPms = canAccessNav(session.user.role, [UserRole.OWNER, UserRole.GENERAL_MANAGER], "/pms");
  const canOpenAi = canAccessNav(
    session.user.role,
    [UserRole.OWNER, UserRole.GENERAL_MANAGER, UserRole.EXECUTIVE_HOUSEKEEPER],
    "/ai",
  );
  const canAssign = canAssignHousekeepers(session.user.role);
  const flash = stats.pmsFlash;
  const flashAt = formatFlashCollectedAt(
    flash?.collectedAt || stats.pmsFlashAt?.toISOString(),
    hotel?.timezone
  );
  const flashProvider = stats.pmsFlashProvider;
  // One tile each. The PMS flash card is the copy to keep when that metric was collected.
  // Otherwise keep the in-app count below, and do not also render an empty flash card.
  const flashOccupancy = flash?.occupancyPercent != null;
  const flashDepartures = flash?.totalDepartures != null;
  const flashOutOfOrder = flash?.ooo != null;
  const labelProvider: PortalPms =
    portal ?? (flashProvider === "SYNXIS" || flashProvider === "SKYTOUCH" ? flashProvider : null);
  const portalName = pmsPortalName(labelProvider);
  const isSynxisFlash = flashProvider === "SYNXIS";
  const flashTitle = isSynxisFlash
    ? "Today from SynXis Room Status"
    : flashProvider === "SKYTOUCH"
      ? "Today from SkyTouch"
      : "Today from PMS";

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">Dashboard</h1>
          <p className="text-muted-foreground">
            Welcome back, {session.user.name} · {ROLE_LABELS[session.user.role]}
            {portalName ? ` · ${portalName} words` : ""}
          </p>
        </div>
        {canImport && (
          <a
            href="#upload-hk-report"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
          >
            <Upload className="h-4 w-4" />
            Upload housekeeping report
          </a>
        )}
      </div>

      {flash && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-xl font-semibold">{flashTitle}</h2>
              <p className="text-sm text-muted-foreground">
                {isSynxisFlash
                  ? "Front Office → Housekeeping → Room Status"
                  : "Home page flash stats"}
                {flashAt ? ` · collected ${flashAt}` : ""}
                {canOpenPms ? (
                  <>
                    {" · "}
                    <Link href="/pms" className="underline underline-offset-2 hover:text-foreground">
                      Collect again
                    </Link>
                  </>
                ) : null}
              </p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {isSynxisFlash ? (
              <>
                <StatCard
                  title="Vacant/Dirty"
                  value={flashValue(flash.vacantDirty ?? flash.vacantDirtyRemaining)}
                  icon={Sparkles}
                  variant="danger"
                />
                <StatCard
                  title="Vacant/Clean"
                  value={flashValue(flash.vacantClean)}
                  icon={CheckCircle}
                  variant="success"
                />
                <StatCard
                  title="Occupied/Dirty"
                  value={flashValue(flash.occupiedDirty)}
                  icon={Sparkles}
                  variant="warning"
                />
                <StatCard
                  title="Occupied/Clean"
                  value={flashValue(flash.occupiedClean)}
                  icon={CheckCircle}
                  variant="success"
                />
                <StatCard title="Stay Overs" value={flashValue(flash.stayovers)} icon={BedDouble} />
                {flashDepartures && (
                  <StatCard title="Departing" value={flashValue(flash.totalDepartures)} icon={LogOut} />
                )}
                <StatCard title="Checked-out" value={flashValue(flash.checkedOut)} icon={DoorOpen} />
                <StatCard title="Arriving" value={flashValue(flash.totalArrivals)} icon={LogIn} />
                {flashOutOfOrder && (
                  <StatCard title="Out of Order" value={flashValue(flash.ooo)} icon={Ban} variant="warning" />
                )}
                <StatCard
                  title="Out Of Inventory"
                  value={flashValue(flash.outOfInventory)}
                  icon={Ban}
                  variant="danger"
                />
              </>
            ) : (
              <>
                {flashOccupancy && (
                  <StatCard
                    title="Today's Occupancy"
                    value={flashValue(flash.occupancyPercent, "%")}
                    icon={Users}
                    variant="info"
                  />
                )}
                <StatCard
                  title="Expected ADR"
                  value={flash.expectedAdr != null ? `$${flash.expectedAdr.toFixed(2)}` : "—"}
                  icon={DollarSign}
                />
                <StatCard title="Total Arrivals" value={flashValue(flash.totalArrivals)} icon={LogIn} />
                <StatCard
                  title="Check-ins Completed"
                  value={flashValue(flash.checkInsCompleted)}
                  icon={CheckCircle}
                  variant="success"
                />
                <StatCard
                  title="Check-ins Remaining"
                  value={flashValue(flash.checkInsRemaining ?? flash.checkIns)}
                  icon={ClipboardCheck}
                  variant="warning"
                />
                {flashDepartures && (
                  <StatCard title="Departures" value={flashValue(flash.totalDepartures)} icon={LogOut} />
                )}
                <StatCard title="Stayovers" value={flashValue(flash.stayovers)} icon={BedDouble} />
                <StatCard title="Vacant" value={flashValue(flash.vacant)} icon={DoorOpen} />
                <StatCard
                  title="Available"
                  value={flashValue(flash.totalRoomsAvailable ?? flash.available)}
                  icon={Home}
                />
                <StatCard
                  title="Vacant / Dirty Remaining"
                  value={flashValue(flash.vacantDirtyRemaining)}
                  icon={Sparkles}
                  variant="danger"
                />
                {flashOutOfOrder && (
                  <StatCard title="Out of Order" value={flashValue(flash.ooo)} icon={Ban} variant="warning" />
                )}
              </>
            )}
          </div>
        </section>
      )}

      {canImport && (
        <section id="upload-hk-report" className="space-y-4 rounded-2xl border border-blue-200 bg-blue-50 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="mb-1 flex items-center gap-2 font-semibold text-blue-950">
                <Upload className="h-5 w-5" />
                Upload housekeeping report
              </div>
              <p className="text-sm text-blue-900">
                Choose today’s PMS report to update room status for housekeeping — Dirty, Clean, occupied, stayover,
                departing, and out of order. Existing rooms stay; unknown room numbers are skipped.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {roomCount === 0 && session.user.role !== UserRole.FRONT_DESK ? (
                <Link
                  href="/upload?mode=build"
                  className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800"
                >
                  Build rooms first
                </Link>
              ) : null}
              <Link
                href="/upload?mode=update"
                className="rounded-xl border border-blue-300 bg-white px-4 py-2 text-sm font-medium text-blue-950 hover:bg-blue-100"
              >
                Full import page
              </Link>
            </div>
          </div>
          {roomCount === 0 ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
              This property has no rooms yet. Build the room list from a housekeeping report first, then come back here
              to update daily statuses.
            </p>
          ) : (
            <div className="rounded-2xl border border-border bg-card p-4">
              <HkUploadForm
                compact
                initialMode="update"
                roomCount={roomCount}
                currentPms={hotel?.reportPms}
                housekeepers={housekeepers.map((hk) => ({
                  id: hk.id,
                  email: hk.email,
                  name: cleaningStaffLabel(hk.name, hk.role),
                }))}
              />
            </div>
          )}
        </section>
      )}

      {canAssign && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="mb-1 flex items-center gap-2 font-semibold text-indigo-950">
                <Sparkles className="h-5 w-5" />
                Assign rooms to housekeepers
              </div>
              <p className="text-sm text-indigo-900">
                Manually pick who cleans each room, or let AI balance unassigned rooms.
              </p>
            </div>
            <Link
              href="/housekeeping"
              className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-800"
            >
              Assign rooms
            </Link>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 font-semibold text-blue-900">
              <Bot className="h-5 w-5" /> AI Insights
            </div>
            <ul className="space-y-1 text-sm text-blue-900">
              {ai.summary.slice(0, 3).map((s, i) => (
                <li key={i}>• {s}</li>
              ))}
            </ul>
          </div>
          {canOpenAi ? (
            <Link href="/ai" className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-blue-800">
              Open AI Assistant
            </Link>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {!flashOccupancy && (
          <StatCard
            title="Today's Occupancy"
            value={`${stats.occupancy}%`}
            subtitle={`${stats.occupied} of ${stats.totalRooms} rooms`}
            icon={Users}
            variant="info"
          />
        )}
        {flash?.totalArrivals == null && (
          <StatCard title="Today's Arrivals" value={stats.arrivals} icon={LogIn} href="/map?filter=arrival" />
        )}
        {!flashDepartures && (
          <StatCard title="Today's Departures" value={stats.departures} icon={LogOut} href="/map?filter=departure" />
        )}
        {flash?.vacantDirtyRemaining == null && flash?.vacantDirty == null && (
          <StatCard title={pmsFilterLabel("dirty", labelProvider)} value={stats.vacantDirty} icon={Sparkles} variant="danger" href="/map?filter=dirty" />
        )}
        {flash?.vacantClean == null && (
          <StatCard title={pmsFilterLabel("clean", labelProvider)} value={stats.vacantClean} icon={CheckCircle} variant="success" href="/map?filter=clean" />
        )}
        {!flashOutOfOrder && (
          <StatCard title="Out of Order" value={stats.outOfOrder} icon={Ban} variant="warning" />
        )}
        <StatCard title="Maintenance Tickets" value={stats.maintenanceTickets} icon={Wrench} href="/maintenance" />
        <StatCard title="Ready to inspect" value={stats.inspectionPending} icon={ClipboardCheck} href="/inspection" />
        <StatCard title="Rush Rooms" value={stats.rushRooms} icon={Zap} variant="danger" />
        <StatCard title="VIP Rooms" value={stats.vipRooms} icon={Crown} variant="warning" />
        <StatCard title="Guest Requests" value={stats.guestRequests} icon={MessageSquare} href="/front-desk" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        <ChartCard title="Cleaning Progress">
          <CleaningProgressChart data={stats.charts.cleaningProgress.map((row) => ({ ...row, name: pmsChartName(row.name, labelProvider) }))} />
        </ChartCard>
        <ChartCard title="Maintenance Status">
          <MaintenanceChart data={stats.charts.maintenanceStatus} />
        </ChartCard>
        <ChartCard title="Room Status">
          <RoomStatusChart data={stats.charts.roomStatus.map((row) => ({ ...row, name: pmsChartName(row.name, labelProvider) }))} />
        </ChartCard>
        <ChartCard title="Average Cleaning Time">
          <MetricChart title="Minutes per room today" value={stats.charts.avgCleaningTime} unit="minutes" />
        </ChartCard>
        <ChartCard title="Inspection Score">
          <MetricChart title="Average pass rate this week" value={stats.charts.inspectionScore} unit="%" />
        </ChartCard>
      </div>
    </div>
  );
}
