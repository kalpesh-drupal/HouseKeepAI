import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { savePublicImage } from "@/lib/save-upload";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const room = await prisma.room.findFirst({
    where: { id, hotelId: session.user.hotelId },
  });
  if (!room) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const photos = await prisma.roomPhoto.findMany({
    where: { roomId: id },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ photos });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const room = await prisma.room.findFirst({
    where: { id, hotelId: session.user.hotelId },
  });
  if (!room) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const form = await req.formData();
  const file = form.get("file");
  const type = String(form.get("type") || "general");
  const caption = String(form.get("caption") || "");

  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "File required" }, { status: 400 });
  }

  try {
    const url = await savePublicImage(file, session.user.hotelId);
    const photo = await prisma.roomPhoto.create({
      data: {
        roomId: id,
        url,
        type,
        caption: caption || `${type} photo by ${session.user.name}`,
      },
    });

    return NextResponse.json({ success: true, photo });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Upload failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const { photoId } = await req.json();

  const photo = await prisma.roomPhoto.findFirst({
    where: { id: photoId, roomId: id, room: { hotelId: session.user.hotelId } },
  });
  if (!photo) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await prisma.roomPhoto.delete({ where: { id: photoId } });
  return NextResponse.json({ success: true });
}
