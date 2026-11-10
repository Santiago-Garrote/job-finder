"use client";

import { Loader2, Wand2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { ModelPicker } from "@/components/run/model-picker";
import { RunProgress } from "@/components/run/run-progress";
import { useRun } from "@/components/run/use-run";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { LlmChoice } from "@/lib/run-events";

export function TailorForm({ choices, automatic }: { choices: LlmChoice[]; automatic: string[] }) {
  const router = useRouter();
  const run = useRun("/api/runs/tailor");

  return (
    <Card>
      <CardContent>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const last = await run.start(new FormData(e.currentTarget));
            if (last?.type === "done" && last.redirect) router.push(last.redirect);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="company">Company</Label>
            <Input id="company" name="company" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="title">Job title</Label>
            <Input id="title" name="title" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="url">Posting URL (optional)</Label>
            <Input id="url" name="url" type="url" placeholder="https://…" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lang">CV language</Label>
            <select
              id="lang"
              name="lang"
              defaultValue="en"
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30"
            >
              <option value="en">English</option>
              <option value="es">Español</option>
            </select>
            <p className="text-xs text-muted-foreground">Section headings and dates. Content stays in your profile&apos;s language.</p>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="description">Job description</Label>
            <Textarea id="description" name="description" required minLength={100} className="min-h-72" />
          </div>
          <div className="sm:col-span-2">
            <ModelPicker choices={choices} automatic={automatic} />
          </div>
          <div className="grid gap-3 sm:col-span-2">
            <Button type="submit" disabled={run.running} className="w-fit">
              {run.running ? <Loader2 className="animate-spin" /> : <Wand2 />}
              {run.running ? "Tailoring…" : "Tailor CV"}
            </Button>
            <RunProgress events={run.events} startedAt={run.startedAt} finishedAt={run.finishedAt} />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
