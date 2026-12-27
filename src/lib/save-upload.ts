import { prisma } from "@/lib/prisma";
import { imageMimeType, isAllowedImage } from "@/lib/image-file";

export async function savePublicImage(file: File, hotelId: string) {
  if (!isAllowedImage(file)) {
    throw new Error("Only image uploads are allowed");
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error("Max file size is 8MB");
  }

  const asset = await prisma.mediaAsset.create({
    data: {
      hotelId,
      mimeType: imageMimeType(file),
      data: Buffer.from(await file.arrayBuffer()),
    },
    select: { id: true },
  });
  return `/api/media/${asset.id}`;
}
