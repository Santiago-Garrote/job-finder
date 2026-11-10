"use client";

import { Check, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DocumentUpload } from "@/components/document-upload";
import { Input } from "@/components/ui/input";
import { answerQuestion } from "@/server/actions";

export interface PendingQuestion {
  id: string;
  question: string;
  kind: string;
  options: string[];
  timesAsked: number;
  jobTitle: string | null;
  company: string | null;
}

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

function QuestionRow({ q }: { q: PendingQuestion }) {
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  // Distinct, real choices ("on" is a browser default for unlabelled options, not a choice).
  const options = [...new Set(q.options.filter((o) => o && o !== "on"))];
  const [saving, start] = useTransition();
  const save = () =>
    start(async () => {
      const res = await answerQuestion(q.id, answer);
      if (!res.ok) return void toast.error(res.error);
      toast.success(
        res.requeued
          ? `Saved. ${res.requeued} application${res.requeued === 1 ? "" : "s"} waiting on it will start again within a minute.`
          : "Saved to your screening answers",
      );
      router.refresh();
    });
  const id = `pq-${q.id}`;
  return (
    <form
      className="grid gap-2 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label htmlFor={id} className="text-sm font-medium">
        {q.question}
      </label>
      <p className="text-xs text-muted-foreground">
        Asked {q.timesAsked} time{q.timesAsked === 1 ? "" : "s"}
        {q.jobTitle && ` · last by ${q.jobTitle} at ${q.company}`}
      </p>
      {q.kind === "file" ? (
        <DocumentUpload questionId={q.id} inputId={id} onSaved={() => router.refresh()} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.length > 0 && options.length <= 12 ? (
            <select id={id} className={`${selectClass} max-w-md`} value={answer} onChange={(e) => setAnswer(e.target.value)}>
              <option value="">Choose…</option>
              {options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : (
            <Input
              id={id}
              className="max-w-md"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder={q.kind === "number" ? "A number" : "Your answer"}
              inputMode={q.kind === "number" ? "decimal" : undefined}
            />
          )}
          <Button type="submit" size="sm" disabled={saving || !answer.trim()}>
            {saving ? <Loader2 className="animate-spin" /> : <Check />} Save
          </Button>
        </div>
      )}
    </form>
  );
}

/**
 * Required questions applications stopped on. Each answer is saved as a screening
 * answer in your profile and reused for every form that asks something similar.
 */
export function PendingQuestions({ questions, title = "Questions to answer" }: { questions: PendingQuestion[]; title?: string }) {
  if (!questions.length) return null;
  return (
    <Card className="border-warning/40">
      <CardHeader>
        <CardTitle>
          {title} ({questions.length})
        </CardTitle>
        <CardDescription>
          Application forms asked these and your profile has no answer, so those applications stopped instead of guessing. Each
          answer is saved under Profile → Screening answers and reused whenever a form asks something similar; applications
          waiting only on these start again by themselves (within a minute, following Dry run and the daily limit).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {questions.map((q) => (
          <QuestionRow key={q.id} q={q} />
        ))}
      </CardContent>
    </Card>
  );
}
