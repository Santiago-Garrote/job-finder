"use client";

import type { Coverage } from "@jf/core";
import { Loader2, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { addProfileSkills } from "@/server/actions";

/**
 * What a posting asks for, colored by whether the profile covers it. With `addable`,
 * uncovered requirements can be picked and added to the profile's skills.
 */
export function RequirementsCard({ coverage, addable = false }: { coverage: Coverage; addable?: boolean }) {
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, start] = useTransition();
  const toggle = (term: string) => setPicked((p) => (p.includes(term) ? p.filter((t) => t !== term) : [...p, term]));

  const add = () =>
    start(async () => {
      const res = await addProfileSkills(picked);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.added.length ? `Added to your skills: ${res.added.join(", ")}` : "Already in your skills");
      setPicked([]);
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          Requirements
          <Badge variant={coverage.score >= 70 ? "default" : "secondary"}>{coverage.score}% match</Badge>
        </CardTitle>
        <CardDescription>
          What the posting asks for, and whether your profile covers it.
          {addable && " Have something that's crossed out? Click it to add it to your skills."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {(["must", "nice"] as const).map((kind) => {
          const ms = coverage.matches.filter((m) => m.kind === kind);
          if (!ms.length) return null;
          return (
            <div key={kind}>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground uppercase">{kind === "must" ? "Required" : "Nice to have"}</p>
              <div className="flex flex-wrap gap-1.5">
                {ms.map((m) =>
                  m.coveredBy || !addable ? (
                    <span
                      key={m.term}
                      title={m.coveredBy ? `Covered by ${m.coveredBy}` : "Not in your profile"}
                      className={
                        m.coveredBy
                          ? "rounded-md bg-success/15 px-2 py-0.5 text-success"
                          : "rounded-md bg-muted px-2 py-0.5 text-muted-foreground line-through decoration-muted-foreground/50"
                      }
                    >
                      {m.term}
                    </span>
                  ) : (
                    <button
                      key={m.term}
                      type="button"
                      aria-pressed={picked.includes(m.term)}
                      title="Not in your profile. Click to add it to your skills"
                      onClick={() => toggle(m.term)}
                      className={cn(
                        "rounded-md px-2 py-0.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                        picked.includes(m.term)
                          ? "bg-primary/15 text-primary ring-1 ring-primary/40"
                          : "bg-muted text-muted-foreground line-through decoration-muted-foreground/50 hover:bg-muted/70 hover:text-foreground",
                      )}
                    >
                      {m.term}
                    </button>
                  ),
                )}
              </div>
            </div>
          );
        })}
        {picked.length > 0 && (
          <div className="grid gap-2 rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">
              Only add what you can back up in an interview: tailored CVs may list these, and later applications may claim them.
            </p>
            <Button size="sm" className="w-fit" disabled={saving} onClick={add}>
              {saving ? <Loader2 className="animate-spin" /> : <Plus />} Add {picked.length} to my skills
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
