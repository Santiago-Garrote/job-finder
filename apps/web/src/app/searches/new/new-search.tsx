"use client";

import type { SearchDraft } from "@jf/discovery";
import { Check, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { draftSearchesFromText } from "@/server/search-actions";
import { SearchForm } from "../search-form";
import { EMPTY_SEARCH, formValueFromQuery, type SearchFormValue } from "../search-value";

const toFormValue = (d: SearchDraft): SearchFormValue =>
  formValueFromQuery(d.query, { ...EMPTY_SEARCH, name: d.name, minScore: d.minScore, intervalHours: d.intervalHours });

/**
 * A new search: describe it and the AI fills in the form (one or a few searches, each
 * reviewed and saved on its own), or fill in the form yourself.
 */
export function NewSearch({ huntId }: { huntId?: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<{ draft: SearchDraft; saved: boolean }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [round, setRound] = useState(0);

  const build = () =>
    start(async () => {
      setError(null);
      const res = await draftSearchesFromText(text);
      if (!res.ok) return setError(res.error);
      setDrafts(res.drafts.map((draft) => ({ draft, saved: false })));
      setRound((n) => n + 1);
    });

  const markSaved = (i: number) => {
    const next = drafts.map((d, j) => (j === i ? { ...d, saved: true } : d));
    setDrafts(next);
    if (next.every((d) => d.saved)) router.push("/searches");
  };

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" /> Describe it
          </CardTitle>
          <CardDescription>
            Say what you&apos;re looking for in your own words; the AI fills in the search below for you to check and save. It
            knows your profile, so “jobs that fit me” works too.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Backend jobs with Node or Java in Buenos Aires, or remote from Argentina. Nothing senior or lead, posted in the last two weeks. Be picky: only good matches."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) build();
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" disabled={pending || !text.trim()} onClick={build}>
              {pending ? <Loader2 className="animate-spin" /> : <Sparkles />} {pending ? "Writing the search…" : drafts.length ? "Write it again" : "Write the search"}
            </Button>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
        </CardContent>
      </Card>

      {drafts.length > 0 ? (
        drafts.map(({ draft, saved }, i) => (
          <section key={`${round}-${i}`} className="grid gap-3">
            <div className="grid gap-0.5">
              <h2 className="font-medium">
                {drafts.length > 1 ? `Search ${i + 1} of ${drafts.length}: ` : ""}
                {draft.name}
              </h2>
              {draft.why && <p className="text-sm text-muted-foreground">{draft.why}</p>}
            </div>
            {saved ? (
              <p className="flex items-center gap-2 text-sm text-success">
                <Check className="size-4" /> Saved
              </p>
            ) : (
              <SearchForm initial={{ ...toFormValue(draft), huntId }} onSaved={() => markSaved(i)} />
            )}
          </section>
        ))
      ) : (
        <SearchForm initial={{ ...EMPTY_SEARCH, huntId }} />
      )}
    </div>
  );
}
