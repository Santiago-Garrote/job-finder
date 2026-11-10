/** Compact relative time for lists: "3h ago", "12d ago"; older than ~2 months shows "Mar 2024". */
export function ago(date: Date | null | undefined, now = Date.now()): string {
  if (!date) return "—";
  const mins = Math.round((now - date.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days <= 60) return `${days}d ago`;
  // Some boards report the original publish date of long-open roles.
  return date.toLocaleDateString("en", { month: "short", year: "numeric" });
}
