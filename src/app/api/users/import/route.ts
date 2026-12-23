import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import {
  parseStaffSpreadsheet,
  STAFF_DEFAULT_PASSWORD,
  STAFF_IMPORT_MAX_ROWS,
} from "@/lib/staff-spreadsheet";

const MANAGER_ROLES = ["OWNER", "GENERAL_MANAGER"];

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

  for (const row of rows) {
    if (!row.name || !row.email || !row.roleRaw) {
      errors.push({ row: row.row, message: "Name, email, and role are required." });
      continue;
    }
    if (!row.email.includes("@")) {
      errors.push({ row: row.row, message: "Email is not valid." });
      continue;
    }
    if (!row.role) {
      errors.push({ row: row.row, message: `Unknown role "${row.roleRaw}".` });
      continue;
    }
    if (row.statusRaw && row.active == null) {
      errors.push({ row: row.row, message: `Unknown status "${row.statusRaw}". Use Active or Inactive.` });
      continue;
    }
    if (row.password && row.password.length < 8) {
      errors.push({ row: row.row, message: "Password must be at least 8 characters." });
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
          role: row.role,
          hotelId,
          passwordHash: await bcrypt.hash(row.password || STAFF_DEFAULT_PASSWORD, 10),
          active: row.active ?? true,
        },
        select: { id: true, name: true, email: true, role: true, active: true },
      });
      created.push(user);
      continue;
    }

    const isSelf = existing.id === session.user.id;
    if (isSelf && row.active === false) {
      errors.push({ row: row.row, message: "You cannot deactivate your own login." });
      continue;
    }
    if (isSelf && row.role !== existing.role) {
      errors.push({ row: row.row, message: "You cannot change your own role." });
      continue;
    }

    const user = await prisma.user.update({
      where: { id: existing.id },
      data: {
        name: row.name,
        role: row.role,
        active: row.active ?? existing.active,
        ...(row.password ? { passwordHash: await bcrypt.hash(row.password, 10) } : {}),
      },
      select: { id: true, name: true, email: true, role: true, active: true },
    });
    if (row.password) {
      await prisma.passwordResetRequest.updateMany({
        where: { userId: existing.id, resolvedAt: null },
        data: { resolvedAt: new Date() },
      });
    }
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
