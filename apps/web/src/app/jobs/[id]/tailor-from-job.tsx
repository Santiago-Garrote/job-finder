"use client";

import { Loader2, Wand2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { ModelPicker } from "@/components/run/model-picker";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { LlmChoice } from "@/lib/run-events";

export function TailorFromJob({ jobId, choices, automatic }: { jobId: string; choices: LlmChoice[]; automatic: string[] }) {
  const router = useRouter();
  const run = useRun("/api/runs/tailor");
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("jobId", jobId);
        const last = await run.start(fd);
        if (last?.type === "done" && last.redirect) router.push(last.redirect);
      }}
    >
      <div className="grid gap-1.5 sm:max-w-60">
        <Label htmlFor="lang">CV language</Label>
        <select id="lang" name="lang" defaultValue="en" className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30">
          <option value="en">English</option>
          <option value="es">Español</option>
        </select>
      </div>
      <ModelPicker choices={choices} automatic={automatic} />
      <Button type="submit" disabled={run.running} className="w-fit">
        {run.running ? <Loader2 className="animate-spin" /> : <Wand2 />} {run.running ? "Tailoring…" : "Tailor CV for this job"}
      </Button>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </form>
  );
}
