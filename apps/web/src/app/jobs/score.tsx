import { cn } from "@/lib/utils";

/** Match score pill; "…" while requirements haven't been read yet. */
export function Score({ score, analyzed, failed }: { score: number | null; analyzed: boolean; failed?: boolean }) {
  if (!analyzed) {
    return (
      <span className="text-xs text-muted-foreground" title={failed ? "Couldn't read this offer" : "Waiting for the worker"}>
        {failed ? "failed" : "…"}
      </span>
    );
  }
  if (score == null) return <span className="text-xs text-muted-foreground" title="Save your profile to score jobs">—</span>;
  const s = Math.round(score);
  return (
    <span
      className={cn(
        "inline-block min-w-11 rounded-md px-1.5 py-0.5 text-center text-xs font-medium tabular-nums",
        s >= 70 ? "bg-success/15 text-success" : s >= 45 ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground",
      )}
    >
      {s}%
    </span>
  );
}
