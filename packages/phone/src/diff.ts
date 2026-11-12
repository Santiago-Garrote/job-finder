import type { Note } from "./protocol.ts";

/** JSON with keys sorted, so two equal notes compare equal however they were built. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** What changed between two sets of notes: new or changed ones to show, gone ones to remove. */
export function diffNotes(before: Note[], after: Note[]): { show: Note[]; remove: string[] } {
  const was = new Map(before.map((n) => [n.id, canonical(n)]));
  const now = new Set(after.map((n) => n.id));
  return {
    show: after.filter((n) => was.get(n.id) !== canonical(n)),
    remove: before.filter((n) => !now.has(n.id)).map((n) => n.id),
  };
}
