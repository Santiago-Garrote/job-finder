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

const CURRENCY_SIGN: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };
const PERIOD_SUFFIX = { hour: "/h", day: "/day", month: "/mo", year: "/yr", project: " fixed" } as const;

/** Pay as posted: "$25–50/h", "€250–750 fixed", "$65k–100k/yr", "1,500–12,500 INR fixed". */
export function formatPay(p: { period: keyof typeof PERIOD_SUFFIX; currency: string; min: number | null; max: number | null }): string {
  const sign = CURRENCY_SIGN[p.currency];
  const n = (x: number) => (x >= 10_000 ? `${Math.round(x / 1000)}k` : x.toLocaleString("en"));
  const range = [p.min, p.max].filter((x): x is number => x !== null).map(n).join("–");
  return `${sign ?? ""}${range}${sign ? "" : ` ${p.currency}`}${PERIOD_SUFFIX[p.period]}`;
}
