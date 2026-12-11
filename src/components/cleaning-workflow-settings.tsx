"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CleaningWorkflow } from "@prisma/client";
import { CLEANING_WORKFLOW_OPTIONS } from "@/lib/cleaning-workflow";
import { cn } from "@/lib/utils";

export function CleaningWorkflowSettings({
  initialWorkflow,
}: {
  initialWorkflow: CleaningWorkflow;
}) {
  const router = useRouter();
  const [workflow, setWorkflow] = useState(initialWorkflow);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save(next: CleaningWorkflow) {
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/hotel/workflow", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cleaningWorkflow: next }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok || !data.success) {
      setMessage(data.error || "Could not save workflow");
      return;
    }
    setWorkflow(next);
    setMessage("Cleaning workflow saved for this property.");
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
              onClick={() => save(option.value)}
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

      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}
