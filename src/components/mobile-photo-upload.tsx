"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PhotoCaptureButton } from "@/components/photo-capture-button";

export function MobilePhotoUpload({ roomId }: { roomId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(type: "before" | "after", file: File) {
    setLoading(true);
    setError(null);
    const form = new FormData();
    form.append("file", file);
    form.append("type", type);
    const res = await fetch(`/api/rooms/${roomId}/photos`, { method: "POST", body: form });
    const data = await res.json().catch(() => null);
    setLoading(false);
    if (!res.ok || !data?.success) {
      setError(data?.error || "Could not save that photo");
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <PhotoCaptureButton
          label={loading ? "..." : "Photo Before"}
          disabled={loading}
          onFile={(file) => upload("before", file)}
          className="flex w-full cursor-pointer flex-col items-center gap-1 rounded-xl border border-border bg-card px-3 py-4 text-sm font-medium disabled:opacity-50"
        />
        <PhotoCaptureButton
          label={loading ? "..." : "Photo After"}
          disabled={loading}
          onFile={(file) => upload("after", file)}
          className="flex w-full cursor-pointer flex-col items-center gap-1 rounded-xl border border-border bg-card px-3 py-4 text-sm font-medium disabled:opacity-50"
        />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
