import type { Engagement, Pay } from "@jf/core";

/**
 * Engagement and pay read from a posting's short text (a title, an HN header line).
 * Only short text: a whole description mentions "contract" for too many other reasons
 * ("smart contracts", "contract automation"); for those the AI reads the description.
 */
const ENGAGEMENT: [Engagement, RegExp][] = [
  ["full_time", /\bfull[- ]?time\b|\btiempo completo\b|\bjornada completa\b|\bpermanent\b|\bFTE\b/i],
  ["part_time", /\bpart[- ]?time\b|\bmedio tiempo\b|\bmedia jornada\b|\bmedia dedicaci[oó]n\b/i],
  ["contract", /\bcontract(or|ors)?\b|\bcontrat(o|ista)\b|\bB2B\b|\bC2C\b|\b1099\b|\bfixed[- ]term\b/i],
  ["freelance", /\bfreelanc(e|er|ing)\b|\bgig\b|\bproject[- ]based\b|\bpor proyecto\b/i],
  ["temporary", /\btemporary\b|\btemp\b|\btemporal\b/i],
  ["internship", /\bintern(ship)?\b|\bpasant[ií]a\b|\bpr[aá]cticas\b/i],
];

export function detectEngagement(text: string | undefined): Engagement[] {
  if (!text) return [];
  return ENGAGEMENT.filter(([, re]) => re.test(text)).map(([e]) => e);
}

/** Rough USD value of one unit, for comparing pay across currencies. Freelancer.com sends its own rate. */
export const USD_PER: Record<string, number> = { USD: 1, EUR: 1.1, GBP: 1.3, CAD: 0.72, AUD: 0.66, CHF: 1.15 };
const SYMBOL: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };

const AMOUNT = String.raw`(\d{1,3}(?:[,.]\d{3})+|\d+(?:\.\d+)?)\s*([kK])?`;
const PAY_RE = new RegExp(
  String.raw`(?:(USD|EUR|GBP|CAD|AUD|CHF)\s*|([$€£])\s*)${AMOUNT}` +
    String.raw`(?:\s*(?:-|–|—|to)\s*(?:USD|EUR|GBP|CAD|AUD|CHF|[$€£])?\s*${AMOUNT})?` +
    String.raw`\s*(?:(?:\/|per |an? )\s*(hour|hr|h|day|month|mo|year|yr|annum)\b)?`,
  "i",
);
const PERIOD: Record<string, Pay["period"]> = { hour: "hour", hr: "hour", h: "hour", day: "day", month: "month", mo: "month", year: "year", yr: "year", annum: "year" };

const num = (digits: string | undefined, k: string | undefined) => {
  if (!digits) return null;
  const n = Number(digits.replace(/[,.](?=\d{3}\b)/g, ""));
  return Number.isFinite(n) ? n * (k ? 1000 : 1) : null;
};

/** The first stated pay in a short text ("$55 - $75/hr", "£115k + equity", "EUR 60/h"), or undefined. */
export function parsePay(text: string | undefined): Pay | undefined {
  const m = text?.match(PAY_RE);
  if (!m) return undefined;
  const currency = (m[1]?.toUpperCase() ?? SYMBOL[m[2]!])!;
  const min = num(m[3], m[4]);
  // "$65k to $100k": a k on the second amount alone applies to both.
  const max = num(m[5], m[6]);
  const lo = min !== null && !m[4] && m[6] && min < 1000 ? min * 1000 : min;
  if (lo === null || lo <= 0) return undefined;
  // Without a stated period, small amounts are hourly and large ones yearly.
  const period = m[7] ? PERIOD[m[7].toLowerCase()]! : (max ?? lo) >= 1000 ? "year" : (max ?? lo) <= 500 ? "hour" : undefined;
  if (!period) return undefined;
  return withUsd({ period, currency, min: lo, max: max !== null && max >= lo ? max : null }, USD_PER[currency]);
}

export function withUsd(p: Omit<Pay, "minUsd" | "maxUsd">, usdPerUnit: number | undefined): Pay {
  const usd = (n: number | null) => (n === null || !usdPerUnit ? null : Math.round(n * usdPerUnit * 100) / 100);
  return { ...p, minUsd: usd(p.min), maxUsd: usd(p.max) };
}

/** Working hours in each pay period, for comparing an hourly rate with a monthly or yearly wage. */
export const HOURS_PER = { hour: 1, day: 8, month: 160, year: 1920 } as const;

/** Pay as USD per hour, or null for fixed budgets and unknown currencies. */
export function hourlyUsd(p: Pay): number | null {
  const best = p.maxUsd ?? p.minUsd;
  if (best === null || p.period === "project") return null;
  return best / HOURS_PER[p.period];
}
