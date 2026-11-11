"use client";

import type { Handoff } from "@jf/db";
import { AppWindow, Check, Monitor, RotateCcw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cancelApplication, markApplicationSubmitted, openHandoff, retryApplication } from "@/server/apply-actions";

const OPEN_LABEL: Record<Handoff["kind"], string> = {
  captcha: "Open it to solve the captcha",
  account: "Open it to sign in",
  finish: "Open it to finish",
  manual: "Open it",
  questions: "",
};

/**
 * `screenUrl`: where the handoff window can be seen when the app runs on a machine
 * without a screen (the server's virtual screen, in the browser); null on a desktop,
 * where the window opens on the screen itself.
 */
export function ApplicationActions({
  id,
  status,
  handoff,
  screenUrl,
}: {
  id: string;
  status: string;
  handoff?: Handoff | null;
  screenUrl?: string | null;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const busy = handoff?.state === "requested" || handoff?.state === "open";
  // Follow the window: opening, open, then sent or back to waiting.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(t);
  }, [busy, router]);
  const canRetry = ["needs_attention", "failed", "dry_run", "cancelled"].includes(status);
  const open = status !== "submitted" && status !== "cancelled";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {handoff?.url && handoff.state !== "done" && (
        <Button size="sm" disabled={pending || busy} onClick={() => start(() => openHandoff(id))}>
          <AppWindow /> {handoff.state === "requested" ? "Opening a window…" : handoff.state === "open" ? "Open" : OPEN_LABEL[handoff.kind]}
        </Button>
      )}
      {handoff?.state === "open" &&
        (screenUrl ? (
          <a href={screenUrl} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm" })}>
            <Monitor /> Show the window
          </a>
        ) : (
          <span className="text-muted-foreground">It&apos;s open in a window on the computer running job-finder.</span>
        ))}
      {canRetry && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => start(() => retryApplication(id))}>
          <RotateCcw /> Run again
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
