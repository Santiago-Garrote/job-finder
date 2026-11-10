"use client";

import { Download, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";

/** Fetch this job's description now (instead of waiting for the worker), then score it. */
export function FetchDescription({ jobId }: { jobId: string }) {
  const router = useRouter();
  const run = useRun("/api/runs/describe");
  return (
    <div className="grid gap-3">
      <Button
        size="sm"
        className="w-fit"
        disabled={run.running}
        onClick={async () => {
          const fd = new FormData();
          fd.set("jobId", jobId);
          await run.start(fd);
          router.refresh();
        }}
      >
        {run.running ? <Loader2 className="animate-spin" /> : <Download />} Fetch description now
      </Button>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </div>
  );
}
