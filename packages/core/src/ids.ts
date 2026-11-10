/** Readable, unique ids for profile items. */

export function slug(s: string): string {
  return (
    s
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "item"
  );
}

export class IdMaker {
  private used = new Set<string>();
  constructor(existing: Iterable<string> = []) {
    for (const id of existing) this.used.add(id);
  }
  /** "Acme Inc." → "acme-inc", then "acme-inc-1", "acme-inc-2"… */
  make(name: string): string {
    const root = slug(name);
    let id = root;
    for (let n = 1; this.used.has(id); n++) id = `${root}-${n}`;
    return this.claim(id);
  }
  /** Numbered children of an owner: "acme-inc-b1", "acme-inc-b2"… */
  child(ownerId: string, prefix = "b"): string {
    let n = 1;
    while (this.used.has(`${ownerId}-${prefix}${n}`)) n++;
    return this.claim(`${ownerId}-${prefix}${n}`);
  }
  private claim(id: string) {
    this.used.add(id);
    return id;
  }
}
