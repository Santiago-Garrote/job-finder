"use client";

import { Loader2, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { ModelPicker } from "@/components/run/model-picker";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";
import type { LlmChoice } from "@/lib/run-events";

/** Apply to this job now (Easy Apply, or on the company's site), with live progress. Dry run or real follows Settings. */
export function ApplyOnLinkedIn({
  jobId,
  dryRun,
  companySite = false,
  outside = false,
  choices,
  automatic,
}: {
  jobId: string;
  dryRun: boolean;
  /** A company-site posting: same run, worded for the company's site. */
  companySite?: boolean;
  /** Not from LinkedIn: by email or on the posting's application page. */
  outside?: boolean;
  choices: LlmChoice[];
  automatic: string[];
}) {
  const router = useRouter();
  const run = useRun("/api/runs/apply");
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("jobId", jobId);
        const last = await run.start(fd);
        if (last?.type === "done" && last.redirect) router.push(last.redirect);
        else router.refresh();
      }}
    >
      <ModelPicker choices={choices} automatic={automatic} />
      <Button type="submit" disabled={run.running} variant={dryRun ? "outline" : "default"} className="w-fit">
        {run.running ? <Loader2 className="animate-spin" /> : <Send />}
        {run.running ? "Applying…" : outside ? (dryRun ? "Dry run" : "Apply") : companySite ? (dryRun ? "Dry run on the company's site" : "Apply on the company's site") : dryRun ? "Dry run Easy Apply" : "Apply with Easy Apply"}
      </Button>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </form>
  );
}
