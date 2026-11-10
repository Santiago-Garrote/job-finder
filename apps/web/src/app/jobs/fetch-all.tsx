"use client";

import { Download, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";

/** Fetch every waiting LinkedIn description now, paced, scoring each as it arrives. */
export function FetchAll({ count }: { count: number }) {
  const router = useRouter();
  const run = useRun("/api/runs/describe-all");
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          disabled={run.running || count === 0}
          onClick={async () => {
            await run.start(new FormData());
            router.refresh();
          }}
        >
          {run.running ? <Loader2 className="animate-spin" /> : <Download />} Fetch all ({count})
        </Button>
        <p className="text-xs text-muted-foreground">
          LinkedIn postings found without their description. The worker fetches one every 1–2 minutes; this does them all
          now, about 15s each. Skipped jobs aren&apos;t fetched.
        </p>
      </div>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </div>
  );
}
