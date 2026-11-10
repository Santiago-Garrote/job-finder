"use client";

import { Loader2, Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button, buttonVariants } from "@/components/ui/button";

/** "Run now" with the live log inline; refreshes the page's stats when done. */
export function RunSearchButton({ searchId }: { searchId: string }) {
  const router = useRouter();
  const run = useRun("/api/runs/search");
  const finished = run.finishedAt !== null && run.events.at(-1)?.type === "done";
  return (
    <div className="grid gap-3">
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={run.running}
          onClick={async () => {
            const fd = new FormData();
            fd.set("searchId", searchId);
            await run.start(fd);
            router.refresh();
          }}
        >
          {run.running ? <Loader2 className="animate-spin" /> : <Play />} Run now
        </Button>
        {finished && (
          <Link href="/jobs" className={buttonVariants({ size: "sm", variant: "outline" })}>
            See jobs
          </Link>
        )}
      </div>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </div>
  );
}
