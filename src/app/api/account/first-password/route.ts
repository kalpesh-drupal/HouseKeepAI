import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findFirst({
    where: { id: session.user.id, hotelId: session.user.hotelId },
  });
  if (!user) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!user.mustChangePassword) {
    return NextResponse.json({ success: true });
  }

  const body = await req.json();
  const action = String(body.action || "");

  if (action === "keep") {
    await prisma.user.update({
      where: { id: user.id },
      data: { mustChangePassword: false },
    });
    return NextResponse.json({ success: true });
  }

  if (action !== "change") {
    return NextResponse.json({ error: "Choose a new password or keep the default password." }, { status: 400 });
  }

  const next = String(body.newPassword || "");
  if (next.length < 8) {
    return NextResponse.json({ error: "New password must be at least 8 characters" }, { status: 400 });
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await bcrypt.hash(next, 10),
      mustChangePassword: false,
    },
  });

  return NextResponse.json({ success: true });
}
