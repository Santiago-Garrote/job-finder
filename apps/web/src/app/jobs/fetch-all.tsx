"use client";

import { Download, Loader2, SearchCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";

const KIND = {
  descriptions: {
    endpoint: "/api/runs/describe-all",
    Icon: Download,
    label: "Fetch all",
    note: "LinkedIn postings found without their description. The worker fetches one every 1–2 minutes; this goes through all of them now, about a minute each (LinkedIn refuses faster bursts), and reads each offer as it arrives. Skipped jobs aren't fetched.",
  },
  checks: {
    endpoint: "/api/runs/check-all",
    Icon: SearchCheck,
    label: "Check all",
    note: "Jobs fetched before the Easy Apply check existed. This opens each job's public LinkedIn page again, about a minute each (LinkedIn refuses faster bursts), to see whether it's Easy Apply or applies on the company site. No AI calls. The worker also does them in the background.",
  },
} as const;

/** Run every waiting LinkedIn fetch now, paced, with live progress. */
export function FetchAll({ kind, count }: { kind: keyof typeof KIND; count: number }) {
  const router = useRouter();
  const k = KIND[kind];
  const run = useRun(k.endpoint);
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
          {run.running ? <Loader2 className="animate-spin" /> : <k.Icon />} {k.label} ({count})
        </Button>
        <p className="max-w-3xl text-xs text-muted-foreground">{k.note}</p>
      </div>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </div>
  );
}
