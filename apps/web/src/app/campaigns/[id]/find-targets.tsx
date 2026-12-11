"use client";

import { Loader2, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TextField } from "@/components/profile-editor/fields";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";

/** Search the web for more targets like the campaign's profile; the live log shows what it finds. */
export function FindTargets({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const run = useRun("/api/runs/find-targets");
  const [count, setCount] = useState("10");
  const [hint, setHint] = useState("");
  return (
    <div className="grid gap-3 rounded-lg border p-3">
      <div className="grid gap-3 sm:grid-cols-[6rem_1fr_auto] sm:items-end">
        <TextField label="How many" type="number" min={1} max={25} value={count} onChange={setCount} />
        <TextField label="Focus (optional)" placeholder="e.g. Córdoba and Mendoza, or companies with many branches" value={hint} onChange={setHint} />
        <Button
          disabled={run.running}
          onClick={async () => {
            const fd = new FormData();
            fd.set("campaignId", campaignId);
            fd.set("count", count);
            fd.set("hint", hint);
            await run.start(fd);
            router.refresh();
          }}
        >
          {run.running ? <Loader2 className="animate-spin" /> : <Search />} Search
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        It searches from the campaign&apos;s &quot;Who it&apos;s for&quot;, reads each one&apos;s own site, and skips anyone already in the campaign. Contacts it didn&apos;t see are left empty. Everything
        lands below, unverified: nothing is written to them until you check them.
      </p>
      <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
    </div>
  );
}
