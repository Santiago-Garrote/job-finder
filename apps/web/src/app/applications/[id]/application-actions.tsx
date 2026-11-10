"use client";

import { Check, RotateCcw, X } from "lucide-react";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { cancelApplication, markApplicationSubmitted, retryApplication } from "@/server/apply-actions";

export function ApplicationActions({ id, status }: { id: string; status: string }) {
  const [pending, start] = useTransition();
  const canRetry = ["needs_attention", "failed", "dry_run", "cancelled"].includes(status);
  const open = status !== "submitted" && status !== "cancelled";
  return (
    <div className="flex flex-wrap gap-2">
      {canRetry && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => start(() => retryApplication(id))}>
          <RotateCcw /> Queue again
        </Button>
      )}
      {open && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => start(() => markApplicationSubmitted(id))}>
          <Check /> I applied myself
        </Button>
      )}
      {open && status !== "in_progress" && (
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(() => cancelApplication(id))}>
          <X /> Cancel
        </Button>
      )}
    </div>
  );
}
