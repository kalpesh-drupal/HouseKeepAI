import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import {
  parseStaffSpreadsheet,
  STAFF_DEFAULT_PASSWORD,
  STAFF_IMPORT_MAX_ROWS,
  STAFF_IMPORT_ROLE,
} from "@/lib/staff-spreadsheet";

const MANAGER_ROLES = ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"];

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!MANAGER_ROLES.includes(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Choose a CSV or Excel staff list." }, { status: 400 });
  }

  const filename = file.name || "staff.csv";
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!buffer.length) {
    return NextResponse.json({ error: "The staff file is empty." }, { status: 400 });
  }

  let rows;
  try {
    rows = await parseStaffSpreadsheet(buffer, filename);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not read that staff list." },
      { status: 400 },
    );
  }

  if (rows.length > STAFF_IMPORT_MAX_ROWS) {
    return NextResponse.json(
      { error: `You can import up to ${STAFF_IMPORT_MAX_ROWS} staff at a time.` },
      { status: 400 },
    );
  }

  const hotelId = session.user.hotelId;
  const created: Array<{ id: string; name: string; email: string; role: string; active: boolean }> = [];
  const updated: Array<{ id: string; name: string; email: string; role: string; active: boolean }> = [];
  const errors: Array<{ row: number; message: string }> = [];
  const seen = new Set<string>();
  const defaultPasswordHash = await bcrypt.hash(STAFF_DEFAULT_PASSWORD, 10);

  for (const row of rows) {
    if (!row.firstName || !row.email) {
      errors.push({ row: row.row, message: "First name and email are required." });
      continue;
    }
    if (!row.email.includes("@")) {
      errors.push({ row: row.row, message: "Email is not valid." });
      continue;
    }
    if (seen.has(row.email)) {
      errors.push({ row: row.row, message: "This email is repeated in the file." });
      continue;
    }
    seen.add(row.email);

    const existing = await prisma.user.findUnique({ where: { email: row.email } });
    if (existing && existing.hotelId !== hotelId) {
      errors.push({ row: row.row, message: "Email already in use." });
      continue;
    }

    if (!existing) {
      const user = await prisma.user.create({
        data: {
          name: row.name,
          email: row.email,
          role: STAFF_IMPORT_ROLE,
          hotelId,
          passwordHash: defaultPasswordHash,
          active: true,
          mustChangePassword: true,
        },
        select: { id: true, name: true, email: true, role: true, active: true },
      });
      created.push(user);
      continue;
    }

    const user = await prisma.user.update({
      where: { id: existing.id },
      data: { name: row.name },
      select: { id: true, name: true, email: true, role: true, active: true },
    });
    updated.push(user);
  }

  const users = await prisma.user.findMany({
    where: { hotelId },
    select: { id: true, name: true, email: true, role: true, active: true },
    orderBy: { name: "asc" },
  });

  return NextResponse.json({
    success: created.length + updated.length > 0,
    created: created.length,
    updated: updated.length,
    errors,
    users,
  });
}
