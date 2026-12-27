"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n/context";
import type { OpenCleanAlert } from "@/lib/forgotten-clean";

function finishLabel(
  action: OpenCleanAlert["finishAction"],
  t: ReturnType<typeof useI18n>["t"]
) {
  if (action === "ready_to_inspect") return t("readyToInspect");
  if (action === "finish_part") return t("forgottenCleanFinishPart");
  if (action === "finish_cart") return t("finishCartFill");
  return t("markClean");
}

export function ForgottenCleanAlert() {
  const { t } = useI18n();
  const pathname = usePathname();
  const [rooms, setRooms] = useState<OpenCleanAlert[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/housekeeping/open-cleans", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { rooms?: OpenCleanAlert[] };
      setRooms(data.rooms ?? []);
    } catch {
      // Keep the last alert if the phone is briefly offline.
    }
  }, []);

  useEffect(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(() => void load(), 30000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [load, pathname]);

  if (rooms.length === 0) return null;

  return (
    <div className="mb-4 space-y-2">
      {rooms.map((room) => {
        const action = finishLabel(room.finishAction, t);
        const title =
          room.kind === "cart"
            ? t("cartFillForgottenTitle")
            : room.lastRoom
              ? t("forgottenCleanLastRoom").replace("{room}", room.label)
              : t("forgottenCleanTitle").replace("{room}", room.label);
        const href = pathname.startsWith("/m") ? room.href : "/housekeeping";
        return (
          <div
            key={`${room.kind}-${room.id}`}
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
          >
            <p className="font-semibold">{title}</p>
            <p className="mt-1 text-sm">
              {(room.kind === "cart" ? t("cartFillForgottenBody") : t("forgottenCleanBody")).replace("{action}", action)}
            </p>
            <Link
              href={href}
              className="mt-3 inline-flex rounded-xl bg-amber-600 px-3 py-2 text-sm font-medium text-white"
            >
              {action}
            </Link>
          </div>
        );
      })}
    </div>
  );
}
