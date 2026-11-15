"use client";

import type { GithubRepoChoice, ProfileInput } from "@jf/core";
import { GitBranch, Loader2, Lock } from "lucide-react";
import Link from "next/link";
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
/** As in @jf/core (MAX_PICKED_REPOS): the AI reads the picked repos all at once. */
const MAX_PICKED = 30;

const RELATION: Record<GithubRepoChoice["relation"], string> = { owner: "yours", member: "your organisation", contributed: "contributed" };

type Account = { login: string; repos: GithubRepoChoice[] } | { error: string } | null;

/** Ticked to start with: real repos (no forks, none empty, not the profile README), newest first. */
const startPicked = (login: string, repos: GithubRepoChoice[]) =>
  new Set(
    repos
      .filter((r) => !r.fork && !r.empty && !r.fullName.endsWith("/.github") && r.fullName.toLowerCase() !== `${login}/${login}`.toLowerCase())
      .slice(0, MAX_PICKED)
      .map((r) => r.fullName),
  );

function RepoPicker({ login, repos }: { login: string; repos: GithubRepoChoice[] }) {
  const [picked, setPicked] = useState(() => startPicked(login, repos));
  const toggle = (name: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Label>
          Your repos, as {login} ({picked.size} of {repos.length} picked{picked.size > MAX_PICKED ? `; at most ${MAX_PICKED}` : ""})
        </Label>
        <button type="button" className="text-xs text-primary underline-offset-4 hover:underline" onClick={() => setPicked(picked.size ? new Set() : startPicked(login, repos))}>
          {picked.size ? "Pick none" : "Pick the usual ones"}
        </button>
      </div>
      <ul className="grid max-h-96 gap-px overflow-y-auto rounded-lg border">
        {repos.map((r) => (
          <li key={r.fullName}>
            <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-muted/50">
              <input type="checkbox" name="repos" value={r.fullName} className="mt-1" checked={picked.has(r.fullName)} onChange={(e) => toggle(r.fullName, e.target.checked)} />
              <span className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium">{r.fullName}</span>
                  {r.private && <Lock className="size-3.5 text-muted-foreground" aria-label="private" />}
                  <span className="text-xs text-muted-foreground">
                    {[RELATION[r.relation], r.language, r.fork && "fork", r.empty && "empty", r.pushed && `pushed ${r.pushed.slice(0, 7)}`, r.stars ? `★ ${r.stars}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {r.description && <span className="text-xs text-muted-foreground">{r.description}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        For each one it reads your own commits and pull requests, so a team project says what you did in it. Missing a repo?
        Paste its link below.
      </p>
    </div>
  );
}

export function GithubFlow({ choices, automatic, account }: { choices: LlmChoice[]; automatic: string[]; account: Account }) {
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
              {g.updated.length > 0 && <p>Already in your profile (your text kept; what your commits add goes at the end of its bullets): {list(g.updated)}.</p>}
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
          {account && "repos" in account && <RepoPicker login={account.login} repos={account.repos} />}
          {account && "error" in account && <p className="text-sm text-warning">GitHub: {account.error}</p>}
          {!account && (
            <p className="text-sm text-muted-foreground">
              <Link href="/settings?section=github" className="text-primary underline-offset-4 hover:underline">
                Connect GitHub
              </Link>{" "}
              to pick from your repos, private ones and those you&apos;ve contributed to included, and to have projects written from your
              own commits and pull requests. Or paste public links:
            </p>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="links">{account && "repos" in account ? "More GitHub links (optional)" : "GitHub links"}</Label>
            <Textarea id="links" name="links" placeholder={"https://github.com/you\nhttps://github.com/your-university-team/project"} className="min-h-24 font-mono text-sm" />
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
