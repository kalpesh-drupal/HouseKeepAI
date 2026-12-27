import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { listOpenCleansForUser } from "@/lib/forgotten-clean";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rooms = await listOpenCleansForUser({
    hotelId: session.user.hotelId,
    userId: session.user.id,
  });
  return NextResponse.json({ rooms });
}
