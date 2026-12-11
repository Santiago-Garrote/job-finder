"use client";

import type { ChatMessage } from "@jf/discovery";
import { Check, Loader2, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { applySearchChanges, chatAboutSearches, type ChangeView } from "@/server/search-actions";

interface Proposal {
  view: ChangeView;
  selected: boolean;
}

interface Turn {
  role: "user" | "assistant";
  content: string;
  proposals?: Proposal[];
  /** What happened when you applied this turn's changes. */
  applied?: string[];
}

/** One conversation per hunt (and one for all searches). */
const storeKey = (huntId?: string) => (huntId ? `jf-search-chat:${huntId}` : "jf-search-chat");

const load = (key: string): Turn[] => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Turn[]) : [];
  } catch {
    return [];
  }
};
const store = (key: string, turns: Turn[]) => {
  try {
    localStorage.setItem(key, JSON.stringify(turns));
  } catch {
    // Private window or full storage: the chat just isn't kept across reloads.
  }
};

/** What the AI is told about its own earlier turns: what it said, what it proposed, and what you applied. */
function forModel(t: Turn): ChatMessage {
  if (t.role === "user" || !t.proposals?.length) return { role: t.role, content: t.content };
  const proposed = t.proposals.map((p) => `${p.view.title}${t.applied ? (p.selected ? " (applied)" : " (not applied)") : " (not applied yet)"}`);
  return { role: "assistant", content: `${t.content}\n[Proposed: ${proposed.join("; ")}]` };
}

/**
 * A conversation about your searches: say what you want, and the AI (seeing your profile,
 * your searches and how each has done) answers with changes to create, edit, pause or
 * delete searches. You tick the ones you want and apply them.
 */
/** `huntId`: the chat works on that hunt's searches, and what it creates goes there. */
export function SearchChat({ huntId }: { huntId?: string } = {}) {
  const router = useRouter();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [thinking, think] = useTransition();
  const [applying, apply] = useTransition();
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTurns(load(storeKey(huntId)));
  }, [huntId]);
  const update = (next: Turn[]) => {
    setTurns(next);
    store(storeKey(huntId), next);
  };
  // A block body: scrollIntoView returns a promise in newer browsers, which React would take for a cleanup function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length, thinking]);

  const send = () => {
    const content = text.trim();
    if (!content || thinking) return;
    const asked = [...turns, { role: "user" as const, content }];
    update(asked);
    setText("");
    think(async () => {
      // A reply that never arrives (the connection dropped, the server restarted) shows up
      // in the chat instead of taking the page down; your message stays, to send again.
      const res = await chatAboutSearches(asked.map(forModel), huntId).catch((e: unknown) => ({
        ok: false as const,
        error: `The reply didn't arrive (${e instanceof Error ? e.message : String(e)}). Send it again.`,
      }));
      if (!res.ok) {
        toast.error(res.error);
        update(turns);
        setText(content);
        return;
      }
      update([...asked, { role: "assistant", content: res.reply, proposals: res.changes.map((view) => ({ view, selected: true })) }]);
    });
  };

  const toggle = (turn: number, i: number) =>
    update(turns.map((t, j) => (j === turn ? { ...t, proposals: t.proposals?.map((p, k) => (k === i ? { ...p, selected: !p.selected } : p)) } : t)));

  const applyTurn = (turn: number) => {
    const picked = turns[turn]?.proposals?.filter((p) => p.selected) ?? [];
    if (!picked.length) return;
    if (picked.some((p) => p.view.change.action === "delete") && !confirm("Deleting a search also deletes its jobs and the applications that weren't sent. Go ahead?")) return;
    apply(async () => {
      const res = await applySearchChanges(picked.map((p) => p.view.change), huntId).catch((e: unknown) => ({
        ok: false,
        results: [`Couldn't apply: ${e instanceof Error ? e.message : String(e)}`],
      }));
      update(turns.map((t, j) => (j === turn ? { ...t, applied: res.results } : t)));
      if (res.ok) toast.success("Applied");
      else toast.error("Some changes couldn't be applied; see the chat.");
      router.refresh();
    });
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" /> Plan your searches with AI
          </CardTitle>
          <CardDescription>
            Tell it what you&apos;re after: the role, your level, where you can work, the kind of work. It sees your profile and
            how each search has done, and proposes searches to create, edit, pause or delete; nothing changes until you apply.
          </CardDescription>
        </div>
        {turns.length > 0 && (
          <Button variant="ghost" size="sm" disabled={thinking || applying} onClick={() => update([])}>
            <MessageSquarePlus /> New conversation
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-4">
        {turns.length > 0 && (
          <div className="grid max-h-[32rem] gap-3 overflow-y-auto pr-1">
            {turns.map((t, i) =>
              t.role === "user" ? (
                <div key={i} className="ml-auto max-w-[85%] rounded-lg bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
                  {t.content}
                </div>
              ) : (
                <div key={i} className="grid max-w-[95%] gap-2">
                  <div className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{t.content}</div>
                  {t.proposals && t.proposals.length > 0 && (
                    <div className="grid gap-2">
                      {t.proposals.map((p, k) => (
                        <label
                          key={k}
                          className={cn(
                            "grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border p-3 text-sm",
                            t.applied ? "opacity-70" : "cursor-pointer hover:bg-muted/40",
                            p.view.change.action === "delete" && "border-destructive/40",
                          )}
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 accent-primary"
                            checked={p.selected}
                            disabled={!!t.applied || applying}
                            onChange={() => toggle(i, k)}
                          />
                          <span className="font-medium">{p.view.title}</span>
                          <span />
                          <span className="grid gap-0.5 text-xs text-muted-foreground">
                            {p.view.change.why && <span className="text-foreground/80">{p.view.change.why}</span>}
                            {p.view.lines.map((l, n) => (
                              <span key={n} className="break-words">
                                {l}
                              </span>
                            ))}
                          </span>
                        </label>
                      ))}
                      {t.applied ? (
                        <div className="grid gap-0.5 text-xs text-muted-foreground">
                          {t.applied.map((r, n) => (
                            <span key={n} className="flex items-center gap-1">
                              <Check className="size-3 text-success" /> {r}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <Button className="w-fit" size="sm" disabled={applying || !t.proposals.some((p) => p.selected)} onClick={() => applyTurn(i)}>
                          {applying ? <Loader2 className="animate-spin" /> : <Check />} Apply {t.proposals.filter((p) => p.selected).length} selected
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ),
            )}
            {thinking && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Looking at your searches; this can take a minute…
              </div>
            )}
            <div ref={end} />
          </div>
        )}
        <div className="grid gap-2">
          <Textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="I'm a software engineering student in Argentina looking for my first job: junior or trainee, remote or in Buenos Aires, plus freelance or contract work on the side. Nothing senior. Clean up what isn't working."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
            }}
          />
          <Button className="w-fit" disabled={thinking || !text.trim()} onClick={send}>
            {thinking ? <Loader2 className="animate-spin" /> : <Send />} Send
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
