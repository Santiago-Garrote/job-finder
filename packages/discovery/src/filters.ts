import type { SearchFilters } from "./query.ts";
import type { Listing } from "./sources/types.ts";

const has = (text: string | undefined, needle: string) => !!text && text.toLowerCase().includes(needle.toLowerCase());

/** Why a listing is dropped, or null to keep it. */
export function rejectReason(l: Listing, f: SearchFilters, now = new Date()): string | null {
  if (f.titleInclude.length && !f.titleInclude.some((w) => has(l.title, w))) return "title not matching";
  if (f.titleExclude.some((w) => has(l.title, w))) return "excluded title";
  if (f.remoteOnly && !l.remote) return "not remote";
  if (f.locationInclude.length) {
    const ok = f.locationInclude.some((w) => has(l.location, w) || (w.toLowerCase() === "remote" && l.remote));
    if (!ok) return "other location";
  }
  if (f.maxAgeDays && l.postedAt && now.getTime() - l.postedAt.getTime() > f.maxAgeDays * 86_400_000) return "too old";
  return null;
}

/** Whether any of the texts mentions remote work. For sources without an explicit remote flag. */
export function looksRemote(...texts: (string | undefined)[]): boolean {
  return texts.some((t) => !!t && /\b(remote|remoto|anywhere|work from home|home office)\b/i.test(t));
}
