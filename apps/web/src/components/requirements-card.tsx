import type { Coverage } from "@jf/core";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** What a posting asks for, colored by whether the profile covers it. */
export function RequirementsCard({ coverage }: { coverage: Coverage }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          Requirements
          <Badge variant={coverage.score >= 70 ? "default" : "secondary"}>{coverage.score}% match</Badge>
        </CardTitle>
        <CardDescription>What the posting asks for, and whether your profile covers it.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {(["must", "nice"] as const).map((kind) => {
          const ms = coverage.matches.filter((m) => m.kind === kind);
          if (!ms.length) return null;
          return (
            <div key={kind}>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground uppercase">{kind === "must" ? "Required" : "Nice to have"}</p>
              <div className="flex flex-wrap gap-1.5">
                {ms.map((m) => (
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
                ))}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
