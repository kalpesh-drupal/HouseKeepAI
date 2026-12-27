"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { compressImageFile } from "@/lib/compress-image";

export function PhotoCaptureButton({
  label,
  disabled = false,
  className,
  onFile,
}: {
  label: string;
  disabled?: boolean;
  className?: string;
  onFile: (file: File) => void | Promise<void>;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  useEffect(() => () => stopCamera(), []);

  useEffect(() => {
    if (!open || !videoRef.current || !streamRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    void videoRef.current.play().catch(() => undefined);
  }, [open]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    setFallback(false);
    try {
      await onFile(await compressImageFile(file));
    } catch {
      setError("Could not use that photo");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function openCamera() {
    setError(null);
    setFallback(false);
    if (!navigator.mediaDevices?.getUserMedia) {
      fileRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });
      streamRef.current = stream;
      setOpen(true);
    } catch {
      setFallback(true);
    }
  }

  async function waitForFrame(video: HTMLVideoElement) {
    if (video.videoWidth > 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Camera preview timed out")), 4000);
      const ready = () => {
        if (video.videoWidth === 0) return;
        window.clearTimeout(timer);
        video.removeEventListener("loadeddata", ready);
        resolve();
      };
      video.addEventListener("loadeddata", ready);
      ready();
    });
  }

  async function takePhoto() {
    const video = videoRef.current;
    if (!video) return;
    setBusy(true);
    try {
      await waitForFrame(video);
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not capture photo");
      ctx.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
      if (!blob) throw new Error("Could not capture photo");
      stopCamera();
      setOpen(false);
      await handleFile(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
    } catch {
      setError("Could not take that photo");
      setBusy(false);
    }
  }

  function closeCamera() {
    stopCamera();
    setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => void openCamera()}
        className={className}
      >
        <Camera className="h-4 w-4" />
        {busy ? "Saving photo…" : label}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        disabled={disabled || busy}
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      {error && <p className="text-sm text-red-600">{error}</p>}
      {fallback && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/50 p-4">
          <div className="w-full space-y-3 rounded-2xl bg-white p-4">
            <p className="text-sm font-medium">Camera could not start. Choose a photo instead.</p>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="w-full rounded-xl bg-primary px-3 py-3 text-sm font-medium text-white"
            >
              Choose photo
            </button>
            <button
              type="button"
              onClick={() => setFallback(false)}
              className="w-full rounded-xl border border-border px-3 py-3 text-sm font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black">
          <div className="flex items-center justify-between px-4 py-3 text-white">
            <p className="text-sm font-medium">Take photo</p>
            <button type="button" onClick={closeCamera} className="rounded-lg bg-white/10 p-2" aria-label="Close camera">
              <X className="h-5 w-5" />
            </button>
          </div>
          <video ref={videoRef} playsInline muted autoPlay className="min-h-0 flex-1 bg-black object-cover" />
          <div className="grid grid-cols-2 gap-3 p-4">
            <button
              type="button"
              onClick={() => {
                closeCamera();
                fileRef.current?.click();
              }}
              className="rounded-xl border border-white/30 px-3 py-3 text-sm font-medium text-white"
            >
              Choose photo
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void takePhoto()}
              className="rounded-xl bg-white px-3 py-3 text-sm font-medium text-black disabled:opacity-50"
            >
              Capture
            </button>
          </div>
        </div>
      )}
    </>
  );
}
