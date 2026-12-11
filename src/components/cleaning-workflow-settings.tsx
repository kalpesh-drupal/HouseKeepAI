"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CleaningWorkflow } from "@prisma/client";
import { CLEANING_WORKFLOW_OPTIONS } from "@/lib/cleaning-workflow";
import { cn } from "@/lib/utils";

export function CleaningWorkflowSettings({
  initialWorkflow,
  initialProtectCleanThroughCheckout = true,
}: {
  initialWorkflow: CleaningWorkflow;
  initialProtectCleanThroughCheckout?: boolean;
}) {
  const router = useRouter();
  const [workflow, setWorkflow] = useState(initialWorkflow);
  const [protectCheckout, setProtectCheckout] = useState(initialProtectCleanThroughCheckout);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save(payload: {
    cleaningWorkflow?: CleaningWorkflow;
    protectCleanThroughCheckout?: boolean;
  }) {
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/hotel/workflow", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok || !data.success) {
      setMessage(data.error || "Could not save settings");
      return;
    }
    if (payload.cleaningWorkflow) setWorkflow(payload.cleaningWorkflow);
    if (payload.protectCleanThroughCheckout != null) {
      setProtectCheckout(Boolean(data.protectCleanThroughCheckout));
    }
    setMessage("Housekeeping settings saved for this property.");
    router.refresh();
  }

  return (
    <div className="space-y-4 rounded-2xl border border-border bg-card p-6">
      <div>
        <h2 className="font-semibold">Housekeeping workflow</h2>
        <p className="text-sm text-muted-foreground">
          Choose how finished rooms reach the PMS for this hotel.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {CLEANING_WORKFLOW_OPTIONS.map((option) => {
          const selected = workflow === option.value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={busy}
              onClick={() => save({ cleaningWorkflow: option.value })}
              className={cn(
                "rounded-xl border p-4 text-left transition disabled:opacity-50",
                selected
                  ? "border-primary bg-primary/5 ring-1 ring-primary"
                  : "border-border hover:bg-muted/50"
              )}
            >
              <p className="font-medium">{option.label}</p>
              <p className="mt-1 text-sm text-muted-foreground">{option.description}</p>
            </button>
          );
        })}
      </div>

      <div className="rounded-xl border border-border bg-muted/30 p-4">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1"
            checked={protectCheckout}
            disabled={busy}
            onChange={(e) => save({ protectCleanThroughCheckout: e.target.checked })}
          />
          <span>
            <span className="font-medium">Protect clean through checkout</span>
            <span className="mt-1 block text-sm text-muted-foreground">
              If housekeeping marks a room clean while the guest is still occupied, wait to write Clean
              to the PMS. After front desk checks out (PMS makes it Dirty), keep Clean in HouseKeepAI
              and write Clean/Ready back to the PMS automatically.
            </span>
          </span>
        </label>
      </div>

      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}
