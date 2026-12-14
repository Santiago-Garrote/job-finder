"use client";

import { FlaskConical, Rocket } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setDryRun } from "@/server/dry-run-actions";

type Item = { key: string; label: string; dry: boolean };

/** What is in dry run (amber: nothing really goes out) and what is live, each switchable right here. */
export function DryRunStrip({ items }: { items: Item[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const anyDry = items.some((i) => i.dry);

  const toggle = (i: Item) => {
    if (i.dry && !confirm(`Go live with "${i.label}"? It will really send and submit from now on.`)) return;
    start(async () => {
      const r = await setDryRun(i.key, !i.dry);
      if (!r.ok) toast.error(r.error);
      else toast.success(i.dry ? `${i.label}: live` : `${i.label}: back to dry run`);
      router.refresh();
    });
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-2 text-xs sm:px-6", anyDry ? "bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100" : "bg-muted text-muted-foreground")}>
      <span className="flex items-center gap-1.5 font-medium">
        {anyDry ? <FlaskConical className="size-3.5" /> : <Rocket className="size-3.5" />}
        {anyDry ? "Dry run: what's marked below isn't really sent" : "Everything is live"}
      </span>
      {items.map((i) => (
        <button
          key={i.key}
          type="button"
          disabled={pending}
          onClick={() => toggle(i)}
          title={i.dry ? "In dry run: click to go live" : "Live: click to switch back to dry run"}
          className={cn(
            "rounded-full border px-2.5 py-0.5 transition-colors disabled:opacity-60",
            i.dry ? "border-amber-600/50 bg-amber-50 font-medium hover:bg-white dark:bg-amber-900/50" : "border-transparent bg-background/70 hover:bg-background",
          )}
        >
          {i.label} · {i.dry ? "dry run" : "live"}
        </button>
      ))}
    </div>
  );
}
