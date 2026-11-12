"use client";

import type { ProfileInput } from "@jf/core";
import { GitBranch, Loader2 } from "lucide-react";
import { useState } from "react";
import { ProfileEditor } from "@/components/profile-editor/editor";
import { ModelPicker } from "@/components/run/model-picker";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { GithubSummary, LlmChoice } from "@/lib/run-events";

const list = (xs: string[]) => xs.join(", ");

export function GithubFlow({ choices, automatic }: { choices: LlmChoice[]; automatic: string[] }) {
  const [result, setResult] = useState<{ draft: ProfileInput; github: GithubSummary } | null>(null);
  const run = useRun("/api/runs/github");

  if (result) {
    const { github: g } = result;
    const nothing = !g.added.length && !g.updated.length && !g.skills.length;
    return (
      <div className="grid gap-4">
        <div className="grid gap-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          {nothing ? (
            <p>Nothing new: your profile already has everything these repos show.</p>
          ) : (
            <>
              {g.added.length > 0 && <p>New projects: {list(g.added)}.</p>}
              {g.updated.length > 0 && <p>Already there, given their repo link and skills (your text kept): {list(g.updated)}.</p>}
              {g.skills.length > 0 && <p>New skills: {list(g.skills)}.</p>}
              <p>Check the new projects against what you really built, then save. Saving updates your profile.</p>
            </>
          )}
          {g.skipped.length > 0 && (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer">Left out ({g.skipped.length})</summary>
              <ul className="mt-1 list-disc pl-5">
                {g.skipped.map((s) => (
                  <li key={s.what}>
                    {s.what}: {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <ProfileEditor initial={result.draft} version={g.version} afterSave="/profile" startDirty={!nothing} />
      </div>
    );
  }

  return (
    <Card>
      <CardContent>
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const last = await run.start(new FormData(e.currentTarget));
            if (last?.type === "done" && last.draft && last.github) setResult({ draft: last.draft, github: last.github });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="links">GitHub links</Label>
            <Textarea id="links" name="links" required placeholder={"https://github.com/you\nhttps://github.com/your-university-team/project"} className="min-h-24 font-mono text-sm" />
            <p className="text-xs text-muted-foreground">
              One per line. A profile or organisation reads its 15 most recently pushed repos (no forks); a repo link reads just that
              one. Public repos only.
            </p>
          </div>
          <ModelPicker choices={choices} automatic={automatic} />
          <Button type="submit" disabled={run.running} className="w-fit">
            {run.running ? <Loader2 className="animate-spin" /> : <GitBranch />}
            {run.running ? "Reading GitHub…" : "Read GitHub"}
          </Button>
          <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
        </form>
      </CardContent>
    </Card>
  );
}
