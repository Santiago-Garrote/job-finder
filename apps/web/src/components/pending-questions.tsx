"use client";

import { ArrowRight, Check, Loader2, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DocumentUpload } from "@/components/document-upload";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { answerQuestion, draftQuestionAnswer } from "@/server/actions";

export interface PendingQuestion {
  id: string;
  question: string;
  kind: string;
  options: string[];
  timesAsked: number;
  jobTitle: string | null;
  company: string | null;
  /** The applications stopped on it, waiting for your answer. */
  applications: { id: string; title: string; company: string }[];
}

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

function QuestionRow({ q, current }: { q: PendingQuestion; current?: string }) {
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  // Distinct, real choices ("on" is a browser default for unlabelled options, not a choice).
  const options = [...new Set(q.options.filter((o) => o && o !== "on"))];
  const [saving, start] = useTransition();
  const [drafting, startDraft] = useTransition();
  /** What the AI's draft rests on, shown under it until you change it. */
  const [basis, setBasis] = useState<{ for: string; text: string } | null>(null);
  const draft = () =>
    startDraft(async () => {
      const res = await draftQuestionAnswer(q.id);
      if (!res.ok) return void toast.error(res.error);
      if (res.answer === null) return void toast.info(`No answer from your profile: ${res.reason}`);
      setAnswer(res.answer);
      setBasis(res.basis ? { for: res.answer, text: res.basis } : null);
    });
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
  // On an application's own page, the others waiting on it.
  const waiting = q.applications.filter((a) => a.id !== current);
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
      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-muted-foreground">Waiting on this:</span>
          {waiting.map((a) => (
            <Link key={a.id} href={`/applications/${a.id}`} className="inline-flex items-center gap-1 hover:underline">
              {a.title} <span className="text-muted-foreground">at {a.company}</span>
              <ArrowRight className="size-3" />
            </Link>
          ))}
        </div>
      )}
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
          ) : q.kind === "number" ? (
            <Input id={id} className="max-w-md" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="A number" inputMode="decimal" />
          ) : (
            // Grows with the answer: a written one from the AI runs to a paragraph.
            <Textarea id={id} className="min-h-8 max-w-2xl" rows={1} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" />
          )}
          <div className="flex flex-wrap items-start gap-2">
            <Button type="button" variant="outline" size="sm" disabled={drafting || saving} onClick={draft}>
              {drafting ? <Loader2 className="animate-spin" /> : <Sparkles />} Write with AI
            </Button>
            <Button type="submit" size="sm" disabled={saving || drafting || !answer.trim()}>
              {saving ? <Loader2 className="animate-spin" /> : <Check />} Save
            </Button>
          </div>
        </div>
      )}
      {basis && basis.for === answer && (
        <p className="text-xs text-muted-foreground">AI draft from your profile: {basis.text}. Check it, edit it if needed, then Save.</p>
      )}
    </form>
  );
}

/**
 * Required questions applications stopped on. Each answer is saved as a screening
 * answer in your profile and reused for every form that asks something similar.
 */
export function PendingQuestions({
  questions,
  title = "Questions to answer",
  current,
}: {
  questions: PendingQuestion[];
  title?: string;
  /** The application whose page this is, left out of each question's links. */
  current?: string;
}) {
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
          <QuestionRow key={q.id} q={q} current={current} />
        ))}
      </CardContent>
    </Card>
  );
}
