import { resolveMx } from "node:dns/promises";
import type { LlmProvider } from "@jf/core/llm";
import { campaign, contactPoint, target, type Db } from "@jf/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { dedupKey, domainOf } from "./targets.ts";

/**
 * Finding targets: the AI searches the web for organizations that fit the campaign's
 * target profile and reads their own sites. Everything it brings is unverified until you
 * check it, with the pages it came from; a field it isn't sure of stays empty.
 */
const Found = z.object({
  targets: z.array(
    z.object({
      name: z.string(),
      website: z.string().describe("Their own site's URL"),
      zone: z.string().describe("City or region, as their site says; empty if not seen"),
      offers: z.string().describe("What they do that's relevant, as seen on their site, in a sentence or two"),
      why: z.string().describe("Why they fit the target profile, in a sentence"),
      fit: z.number().int().min(0).max(100).describe("How well they fit, 0–100"),
      email: z.string().describe("A contact email seen on their site; empty if none was seen"),
      phone: z.string().describe("A phone number seen on their site; empty if none"),
      whatsapp: z.boolean().describe("The site says that number is on WhatsApp (a WhatsApp link or label)"),
      contactForm: z.string().describe("Their contact form's URL when there's no email; empty otherwise"),
      person: z.string().describe("A named person to write to, if their site names one for this; empty otherwise"),
      sources: z.array(z.string()).describe("The URLs where you saw all this"),
    }),
  ),
});

const SYSTEM = `You research organizations for an outreach campaign, using web search and by reading their websites.
- Find real organizations that fit the target profile. Prefer ones whose own site shows they do the relevant work.
- Every field must come from what you saw, mostly on their own website. Never guess an email or a phone: if you didn't see it, leave it empty. Wrong is worse than empty.
- Skip anyone in the exclusion list (by name or website), directories, marketplaces, news articles and the sender's competitors unless the profile asks for them.
- List the URLs you used for each one in sources.
- Return up to the number asked; fewer is fine when you can't find more good ones.`;

export interface FindResult {
  added: { id: string; name: string }[];
  skipped: { name: string; why: string }[];
}

/** Whether a domain can receive email (it has MX records). Null when it can't be told. */
async function receivesMail(domain: string): Promise<boolean | null> {
  try {
    return (await resolveMx(domain)).length > 0;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOTFOUND" || code === "ENODATA" ? false : null;
  }
}

export async function findTargets(
  db: Db,
  llm: LlmProvider,
  opts: { campaignId: string; count: number; hint?: string; log: (m: string) => void },
): Promise<FindResult> {
  const [c] = await db.select().from(campaign).where(eq(campaign.id, opts.campaignId));
  if (!c) throw new Error("Campaign not found.");
  if (!c.targetProfile.trim() && !c.goal.trim()) throw new Error("Write who the campaign is for (Setup → Who it's for) first: the search starts from it.");
  const existing = await db.select({ name: target.name, website: target.website, key: target.dedupKey }).from(target).where(eq(target.campaignId, c.id));

  opts.log(`Searching the web for up to ${opts.count} (this takes a few minutes)`);
  const res = await llm.generateObject({
    task: "extract",
    step: "outreach-find",
    system: SYSTEM,
    prompt: [
      `What the sender offers: ${c.goal}`,
      `Who it's for: ${c.targetProfile}`,
      opts.hint?.trim() ? `This time, focus on: ${opts.hint.trim()}` : "",
      `Language of the campaign: ${c.lang}`,
      `Find up to ${opts.count}.`,
      "",
      `Exclusion list (already in the campaign):\n${existing.map((e) => `- ${e.name}${e.website ? ` (${domainOf(e.website)})` : ""}`).join("\n") || "(none)"}`,
    ]
      .filter((l) => l !== "")
      .join("\n"),
    schema: Found,
    schemaName: "found_targets",
    maxTokens: 8000,
    web: true,
    timeoutMs: 15 * 60_000,
  });

  const keys = new Set(existing.map((e) => e.key));
  const out: FindResult = { added: [], skipped: [] };
  const today = new Date().toISOString().slice(0, 10);
  for (const f of res.object.targets.slice(0, opts.count)) {
    const domain = domainOf(f.website);
    if (!domain) {
      out.skipped.push({ name: f.name, why: "no website" });
      continue;
    }
    const key = dedupKey({ name: f.name, website: f.website });
    if (keys.has(key)) {
      out.skipped.push({ name: f.name, why: "already in the campaign" });
      continue;
    }
    keys.add(key);

    let email = f.email.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = "";
    const notes: string[] = [];
    if (email && (await receivesMail(email.split("@")[1]!)) === false) {
      notes.push(`Email ${email} dropped: its domain doesn't receive mail.`);
      email = "";
    }
    const research = [
      f.zone ? `Zona: ${f.zone}` : "",
      `Qué ofrecen (visto): ${f.offers}`,
      `Por qué: ${f.why}`,
      ...notes,
      `Fuentes: ${f.sources.join(" · ") || "—"}`,
      `Encontrado por búsqueda con IA el ${today}; sin verificar.`,
    ]
      .filter(Boolean)
      .join("\n");

    const [t] = await db
      .insert(target)
      .values({ campaignId: c.id, name: f.name.trim(), website: f.website.trim(), dedupKey: key, research, fit: f.fit, fitReason: f.why, foundVia: f.sources[0] ?? "AI search", lang: c.lang })
      .onConflictDoNothing()
      .returning({ id: target.id });
    if (!t) {
      out.skipped.push({ name: f.name, why: "already in the campaign" });
      continue;
    }
    const source = f.sources[0] ?? "AI search";
    const points = [
      email ? { channel: "email" as const, value: email } : null,
      f.phone.replace(/\D/g, "").length >= 8 ? { channel: (f.whatsapp ? "whatsapp" : "phone") as "whatsapp" | "phone", value: f.phone.replace(/[^\d+]/g, "") } : null,
      !email && f.contactForm.trim() ? { channel: "form" as const, value: f.contactForm.trim() } : null,
    ].filter((p) => p !== null);
    if (points.length) await db.insert(contactPoint).values(points.map((p) => ({ targetId: t.id, ...p, person: f.person.trim() || null, source }))).onConflictDoNothing();
    out.added.push({ id: t.id, name: f.name });
    opts.log(`  ${f.name} (${domain})${email ? "" : points.length ? ", no email seen" : ", no contact seen"}`);
  }
  return out;
}
