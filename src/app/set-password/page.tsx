"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isMobileLoginRequest, mobileHomeForRole } from "@/lib/mobile-home";
import { isMobileViewport } from "@/lib/mobile-routes";

function SetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function nextPath() {
    const mobile =
      isMobileLoginRequest(searchParams.get("mobile"), searchParams.get("callbackUrl")) ||
      isMobileViewport();
    return mobile ? mobileHomeForRole() : "/dashboard";
  }

  async function finish(action: "change" | "keep") {
    setError("");
    if (action === "change") {
      if (newPassword.length < 8) {
        setError("New password must be at least 8 characters");
        return;
      }
      if (newPassword !== confirm) {
        setError("New passwords do not match");
        return;
      }
    }
    setLoading(true);
    const res = await fetch("/api/account/first-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "keep" ? { action } : { action, newPassword }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok || !data.success) {
      setError(data.error || "Could not save that choice");
      return;
    }
    router.push(nextPath());
    router.refresh();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void finish("change");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-md rounded-2xl border border-border bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold">Create a new password</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You signed in with the temporary password. You can create a new password now, or keep the default password.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-3">
          <input
            type="password"
            minLength={8}
            placeholder="New password (min 8 characters)"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-xl border border-border px-3 py-2 text-sm"
            autoComplete="new-password"
          />
          <input
            type="password"
            minLength={8}
            placeholder="Confirm new password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full rounded-xl border border-border px-3 py-2 text-sm"
            autoComplete="new-password"
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {loading ? "Saving…" : "Save new password"}
          </button>
        </form>
        <button
          type="button"
          disabled={loading}
          onClick={() => void finish("keep")}
          className="mt-3 w-full rounded-xl border border-border px-4 py-2 text-sm hover:bg-muted disabled:opacity-50"
        >
          Keep default password
        </button>
      </div>
    </div>
  );
}

export default function SetPasswordPage() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center">Loading…</div>}>
      <SetPasswordForm />
    </Suspense>
  );
}
