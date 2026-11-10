"use client";

import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Loader2, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { RunEvent } from "@/lib/run-events";
import { cn } from "@/lib/utils";

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const REASON: Record<string, string> = {
  rate_limited: "hit its usage limit",
  config: "isn't set up",
  unavailable: "didn't respond",
  invalid_output: "returned unusable output",
  refusal: "declined",
  truncated: "ran out of output space",
};

/** Live log of a run: steps, which provider is being tried, fallbacks, elapsed time. */
export function RunProgress({
  events,
  startedAt,
  finishedAt,
}: {
  events: RunEvent[];
  startedAt: number | null;
  finishedAt: number | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = startedAt !== null && finishedAt === null;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [running]);

  if (startedAt === null) return null;
  const elapsed = (finishedAt ?? now) - startedAt;
  // Only the newest attempt can still be in flight.
  const lastIndex = events.length - 1;

  return (
    <div className="grid gap-2 rounded-lg border bg-muted/30 p-4 text-sm" role="status" aria-label="Run progress">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{running ? "Working…" : events.at(-1)?.type === "error" ? "Stopped" : "Done"}</span>
        <span className="flex items-center gap-1 tabular-nums">
          <Clock className="size-3.5" /> {seconds(elapsed)}
        </span>
      </div>
      <ol className="grid gap-1.5">
        {events.map((e, i) => {
          switch (e.type) {
            case "step":
              return (
                <li key={i} className={cn("font-medium", i > 0 && "mt-1")}>
                  {e.label}
                </li>
              );
            case "info":
              return (
                <li key={i} className="pl-3 text-muted-foreground">
                  {e.label}
                </li>
              );
            case "attempt": {
              const pending = running && i === lastIndex;
              return (
                <li key={i} className="flex items-center gap-2 pl-3 text-muted-foreground">
                  {pending ? <Loader2 className="size-4 animate-spin" /> : <CircleDashed className="size-4" />}
                  Asking {e.label} <span className="font-mono text-xs">({e.model})</span>
                </li>
              );
            }
            case "attempt_ok":
              return (
                <li key={i} className="flex items-center gap-2 pl-3 text-success">
                  <CheckCircle2 className="size-4" /> {e.label} answered with{" "}
                  <span className="font-mono text-xs">{e.model}</span> in {seconds(e.latencyMs)}
                </li>
              );
            case "attempt_failed":
              return (
                <li key={i} className="grid gap-0.5 pl-3 text-destructive">
                  <span className="flex items-center gap-2">
                    <XCircle className="size-4" /> {e.label} {REASON[e.reason] ?? "failed"}
                    {e.latencyMs >= 100 && ` after ${seconds(e.latencyMs)}`}
                  </span>
                  <span className="pl-6 text-xs break-words whitespace-pre-wrap opacity-80">{e.error}</span>
                </li>
              );
            case "skipped":
              return (
                <li key={i} className="flex items-center gap-2 pl-3 text-warning">
                  <AlertTriangle className="size-4" /> Skipped {e.label}: usage limit, retrying after{" "}
                  {new Date(e.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </li>
              );
            case "error":
              return (
                <li key={i} role="alert" className="mt-1 break-words whitespace-pre-wrap text-destructive">
                  {e.message}
                </li>
              );
            case "done":
              return null;
          }
        })}
      </ol>
    </div>
  );
}
