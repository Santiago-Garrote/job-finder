"use client";

import { Star, X } from "lucide-react";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setJobStatus } from "@/server/search-actions";

/** Shortlist / skip toggles. Clicking the active one returns the job to "new". */
export function JobActions({ id, status, size = "icon-sm" }: { id: string; status: string; size?: "icon-sm" | "sm" }) {
  const [pending, start] = useTransition();
  const set = (next: "shortlisted" | "skipped") => start(() => setJobStatus(id, status === next ? "new" : next));
  const labelled = size === "sm";
  return (
    <div className="flex gap-1">
      <Button
        variant={status === "shortlisted" ? "default" : "ghost"}
        size={size}
        disabled={pending}
        onClick={() => set("shortlisted")}
        aria-label="Shortlist"
        title="Shortlist"
      >
        <Star /> {labelled && (status === "shortlisted" ? "Shortlisted" : "Shortlist")}
      </Button>
      <Button
        variant={status === "skipped" ? "secondary" : "ghost"}
        size={size}
        disabled={pending}
        onClick={() => set("skipped")}
        aria-label="Skip"
        title="Skip"
      >
        <X /> {labelled && (status === "skipped" ? "Skipped" : "Skip")}
      </Button>
    </div>
  );
}
