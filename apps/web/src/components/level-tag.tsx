import { AUTOMATION_LEVEL, NEEDS_YOU, TONE_CLASS } from "@/lib/application-status";
import { cn } from "@/lib/utils";

/** How far up the bot had to go on the last attempt, and whether it then still needed you. */
export function LevelTag({ level, status, className }: { level: string | null; status: string; className?: string }) {
  const l = level ? AUTOMATION_LEVEL[level] : undefined;
  if (!l) return null;
  const you = NEEDS_YOU.has(status);
  return (
    <span
      title={`${l.hint}${you ? " Then it still needed you." : ""}`}
      className={cn("w-fit rounded-md px-2 py-0.5 text-xs", TONE_CLASS[you ? "warning" : l.tone], className)}
    >
      {l.label}
      {you && " → you"}
    </span>
  );
}
