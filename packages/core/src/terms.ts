/** Text-matching helpers shared by the tailoring validator and job scoring. */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whole-term match that copes with tech names like "C++", "Node.js", ".NET", "C#".
 * Terms of 3 chars or fewer match case-sensitively so "Go" doesn't hit "go to market".
 */
export function containsTerm(text: string, term: string): boolean {
  const t = term.trim();
  if (!t) return false;
  const flags = t.length <= 3 ? "u" : "iu";
  return new RegExp(`(?<![\\p{L}\\p{N}_+#.])${escape(t)}(?![\\p{L}\\p{N}_+#])`, flags).test(text);
}

/** Numeric tokens ("40%", "3.5", "1,200" → "40", "3.5", "1200"). */
export function extractNumbers(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => normalizeNumber(m[0]));
}

function normalizeNumber(n: string): string {
  // "1,200" / "1.200" thousands separators → "1200"; keep a single decimal part.
  if (/^\d{1,3}([.,]\d{3})+$/.test(n)) return n.replace(/[.,]/g, "");
  return n.replace(",", ".");
}
