import { requireAuth } from "@/lib/session";
import { UserRole } from "@prisma/client";
import { HkUploadForm } from "@/components/hk-upload-form";
import { CLEANING_STAFF_ROLES, cleaningStaffLabel } from "@/lib/utils";
import { prisma } from "@/lib/prisma";
import Link from "next/link";

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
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
  const allowBuild = session.user.role !== UserRole.FRONT_DESK;
  const initialMode = !allowBuild
    ? "update"
    : params.mode === "build"
      ? "build"
      : params.mode === "update"
        ? "update"
        : undefined;

  const [housekeepers, roomCount, hotel] = await Promise.all([
    prisma.user.findMany({
      where: { hotelId: session.user.hotelId, role: { in: CLEANING_STAFF_ROLES }, active: true },
      select: { id: true, name: true, email: true, role: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    }),
    prisma.room.count({ where: { hotelId: session.user.hotelId } }),
    prisma.hotel.findUnique({
      where: { id: session.user.hotelId },
      select: { reportPms: true },
    }),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="mb-1 text-sm font-medium text-primary">Match your PMS report</p>
        <h1 className="text-3xl font-bold">Housekeeping report import</h1>
        <p className="mt-2 text-muted-foreground">
          Choose SkyTouch, Choice Advantage, Synxis, PEP, or another PMS.{" "}
          {allowBuild ? (
            <>
              <strong>Build property</strong> saves room numbers and types, then <strong>Update status</strong> applies
              that PMS’s housekeeping and guest-stay values.
            </>
          ) : (
            <>
              <strong>Update status</strong> applies that PMS’s housekeeping and guest-stay values to rooms already on
              the property.
            </>
          )}
        </p>
        {allowBuild ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Prefer live sync?{" "}
            <Link href="/pms" className="text-primary underline">
              Connect a PMS instead
            </Link>
          </p>
        ) : null}
      </div>
      <HkUploadForm
        housekeepers={housekeepers.map((hk) => ({
          id: hk.id,
          email: hk.email,
          name: cleaningStaffLabel(hk.name, hk.role),
        }))}
        roomCount={roomCount}
        initialMode={initialMode}
        currentPms={hotel?.reportPms}
        allowBuild={allowBuild}
      />
    </div>
  );
}
