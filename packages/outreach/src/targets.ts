import { CHANNELS, contactPoint, target, type CampaignChannels, type Channel, type Db } from "@jf/db";
import { sql } from "drizzle-orm";

/** A target as pasted or imported, before it's in the database. */
export interface TargetInput {
  name: string;
  website?: string;
  email?: string;
  linkedin?: string;
  phone?: string;
  /** A contact form's URL. */
  form?: string;
  person?: string;
  role?: string;
  notes?: string;
}

/** The website's domain, without "www." (null when there isn't one). */
export function domainOf(website: string | null | undefined): string | null {
  const w = website?.trim();
  if (!w) return null;
  try {
    return new URL(/^https?:\/\//i.test(w) ? w : `https://${w}`).hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

/** One target per campaign: by website domain, else email, else name. */
export function dedupKey(t: { name: string; website?: string | null; email?: string | null }): string {
  return domainOf(t.website) ?? t.email?.trim().toLowerCase() ?? t.name.trim().replace(/\s+/g, " ").toLowerCase();
}

const FIELDS: Record<string, keyof TargetInput> = {
  name: "name",
  company: "name",
  organization: "name",
  empresa: "name",
  nombre: "name",
  website: "website",
  web: "website",
  site: "website",
  url: "website",
  sitio: "website",
  email: "email",
  mail: "email",
  "e-mail": "email",
  correo: "email",
  linkedin: "linkedin",
  phone: "phone",
  whatsapp: "phone",
  telefono: "phone",
  teléfono: "phone",
  form: "form",
  contact_form: "form",
  formulario: "form",
  person: "person",
  contact: "person",
  contacto: "person",
  role: "role",
  rol: "role",
  cargo: "role",
  notes: "notes",
  notas: "notes",
  research: "notes",
};

/** CSV (or tab-separated) with a header row. Columns it doesn't know are ignored; empty cells are left out. */
export function parseTargets(text: string): TargetInput[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0]!.includes("\t") ? "\t" : ",";
  const header = splitRow(lines[0]!, sep).map((h) => FIELDS[h.trim().toLowerCase()]);
  if (!header.includes("name")) throw new Error("The first row has to name the columns, with one called name (or company).");
  const out: TargetInput[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitRow(line, sep);
    const row: Partial<TargetInput> = {};
    header.forEach((field, i) => {
      const v = cells[i]?.trim();
      if (field && v) row[field] = v;
    });
    if (row.name) out.push(row as TargetInput);
  }
  return out;
}

function splitRow(line: string, sep: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) cells.push(cur), (cur = "");
    else cur += c;
  }
  cells.push(cur);
  return cells;
}

/**
 * Add targets to a campaign, skipping the ones already in it. Everything imported is
 * unverified until you check it.
 */
export async function importTargets(db: Db, campaignId: string, rows: TargetInput[], foundVia: string): Promise<{ added: number; skipped: number }> {
  let added = 0;
  for (const r of rows) {
    const [t] = await db
      .insert(target)
      .values({
        campaignId,
        kind: "org",
        name: r.name.trim(),
        website: r.website?.trim() || null,
        dedupKey: dedupKey(r),
        research: r.notes?.trim() ?? "",
        foundVia,
      })
      .onConflictDoNothing()
      .returning({ id: target.id });
    if (!t) continue;
    added++;
    const points: { channel: Channel; value: string }[] = [
      { channel: "email", value: r.email?.trim().toLowerCase() ?? "" },
      { channel: "linkedin", value: r.linkedin?.trim() ?? "" },
      { channel: "whatsapp", value: r.phone?.replace(/[^\d+]/g, "") ?? "" },
      { channel: "form", value: r.form?.trim() ?? "" },
    ];
    const values = points.filter((p) => p.value).map((p) => ({ targetId: t.id, ...p, person: r.person?.trim() || null, role: r.role?.trim() || null, source: foundVia }));
    if (values.length) await db.insert(contactPoint).values(values).onConflictDoNothing();
  }
  return { added, skipped: rows.length - added };
}

export interface PointRef {
  id: string;
  channel: Channel;
  status: "unverified" | "verified" | "wrong" | "bounced";
  priority: number;
}

/**
 * The contact point a message goes to: the campaign's channels in order (email first),
 * verified points before unverified ones, then by priority. Wrong and bounced points are
 * never used. `verifiedOnly`: auto sends never go to unverified data.
 */
export function pickContact<P extends PointRef>(points: P[], channels: CampaignChannels, opts: { verifiedOnly?: boolean; exclude?: string[] } = {}): P | null {
  const usable = points.filter(
    (p) => channels[p.channel] && (p.status === "verified" || (p.status === "unverified" && !opts.verifiedOnly)) && !opts.exclude?.includes(p.id),
  );
  usable.sort(
    (a, b) =>
      CHANNELS.indexOf(a.channel) - CHANNELS.indexOf(b.channel) ||
      Number(b.status === "verified") - Number(a.status === "verified") ||
      a.priority - b.priority,
  );
  return usable[0] ?? null;
}

/** Contact points of a target, for pickContact. */
export async function pointsOf(db: Db, targetId: string) {
  return db
    .select({ id: contactPoint.id, channel: contactPoint.channel, status: contactPoint.status, priority: contactPoint.priority, value: contactPoint.value, person: contactPoint.person })
    .from(contactPoint)
    .where(sql`${contactPoint.targetId} = ${targetId}`);
}
