"use client";

import type { ProfileInput } from "@jf/core";
import { Loader2, Sparkles } from "lucide-react";
import { useState } from "react";
import { ProfileEditor } from "@/components/profile-editor/editor";
import { ModelPicker } from "@/components/run/model-picker";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { LlmChoice } from "@/lib/run-events";

export function ImportFlow({ choices, automatic }: { choices: LlmChoice[]; automatic: string[] }) {
  const [draft, setDraft] = useState<ProfileInput | null>(null);
  const run = useRun("/api/runs/import");

  if (draft) {
    return (
      <div className="grid gap-4">
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          Check every section against your CV, then add the skills each bullet shows and your form answers. Saving replaces your
          current profile.
        </p>
        <ProfileEditor initial={draft} version={null} afterSave="/profile" />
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
            if (last?.type === "done" && last.draft) setDraft(last.draft);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="file">CV as PDF</Label>
            <Input id="file" name="file" type="file" accept="application/pdf" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="text">…or paste it</Label>
            <Textarea id="text" name="text" placeholder="Paste your CV text here" className="min-h-64" />
          </div>
          <ModelPicker choices={choices} automatic={automatic} />
          <Button type="submit" disabled={run.running} className="w-fit">
            {run.running ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {run.running ? "Reading your CV…" : "Import"}
          </Button>
          <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
        </form>
      </CardContent>
    </Card>
  );
}
