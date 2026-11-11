import { applyRule, type Db } from "@jf/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Locator, Page } from "playwright";
import { z } from "zod";
import { readFields, uploadTo } from "./easy-apply.ts";
import { advance, body, dismissCookies, fillPage, record, shot, submit, type SiteOutcome, type SiteRun } from "./site-form.ts";
import type { ApplySystem } from "./systems.ts";

/**
 * Rules: a way through an application site written as data, in a fixed vocabulary the
 * interpreter below runs without any AI. Built-in ones cover the common one-page systems;
 * the AI fallback writes new ones for sites it got through. Being data (never code), a
 * rule can only click, fill, upload and submit on the site it was learned for.
 */

/** An element by accessible role and name. `name` is a case-insensitive pattern. */
const Target = z.object({
  role: z.enum(["button", "link", "tab"]).optional(),
  name: z.string().min(1),
});
export type Target = z.infer<typeof Target>;

export const RuleStep = z.discriminatedUnion("action", [
  /** Click a button/link/tab; optional ones are skipped when absent (a banner, an intro page). */
  z.object({ action: z.literal("click"), target: Target, optional: z.boolean().optional() }),
  z.object({ action: z.literal("dismissCookies") }),
  /** Fill every visible field from your profile (and the CV/documents into uploads). */
  z.object({ action: z.literal("fill") }),
  /** Put the CV or a saved document into the upload whose label matches `near`. */
  z.object({ action: z.literal("upload"), what: z.enum(["cv", "document"]), near: z.string().min(1) }),
  /** The final submit; a dry run stops here. */
  z.object({ action: z.literal("submit"), target: Target, expect: z.string().optional() }),
  /** Text that has to be on the page now (a confirmation, the right page). */
  z.object({ action: z.literal("expect"), text: z.string().min(1) }),
]);
export type RuleStep = z.infer<typeof RuleStep>;

export interface Rule {
  /** "builtin:<system>" for built-in rules, a database id for learned ones. */
  id: string;
  domain: string | null;
  system: string | null;
  steps: RuleStep[];
  status: "draft" | "active" | "disabled";
  source: "builtin" | "ai";
}

/** Escape text for an exact, case-insensitive name pattern (what learned rules store). */
export const exactName = (text: string) => `^\\s*${text.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`;

const pattern = (source: string) => new RegExp(source, "i");

/** The first visible element matching a target (any of button/link/tab when no role is given). */
export async function locate(page: Page, target: Target): Promise<Locator | null> {
  const roles = target.role ? [target.role] : (["button", "link", "tab"] as const);
  for (const role of roles) {
    const el = page.getByRole(role, { name: pattern(target.name) }).first();
    if (await el.isVisible().catch(() => false)) return el;
  }
  return null;
}

export type RuleResult = SiteOutcome | { status: "rule_failed"; step: number; reason: string };

/** Run a rule step by step. A step that can't be done fails the rule (and the caller tries something else). */
export async function runRule(rule: Rule, run: SiteRun): Promise<RuleResult> {
  run.log(rule.source === "builtin" ? `Using the built-in steps for ${rule.system}` : `Using the steps learned for ${rule.domain ?? rule.system}`);
  for (const [i, step] of rule.steps.entries()) {
    run.step++;
    const fail = (reason: string): RuleResult => ({ status: "rule_failed", step: i, reason });
    switch (step.action) {
      case "dismissCookies":
        await dismissCookies(run.page);
        break;
      case "click": {
        const el = await locate(run.page, step.target);
        if (!el) {
          if (step.optional) break;
          return fail(`no "${step.target.name}" to click`);
        }
        if (!(await el.isEnabled().catch(() => true))) return fail(`"${step.target.name}" is disabled`);
        const stop = await advance(run, el);
        if (stop) return stop;
        break;
      }
      case "fill": {
        const r = await fillPage(run);
        if ("status" in r) return r;
        break;
      }
      case "upload": {
        const field = (await readFields(body(run.page))).find((f) => f.kind === "file" && pattern(step.near).test(f.label));
        if (!field) return fail(`no upload labelled "${step.near}"`);
        const file = step.what === "cv" ? run.cvPath : await run.document?.(field.label);
        if (!file) {
          return { status: "needs_attention", reason: `It asks you to upload: ${field.label}.`, questions: [{ question: field.label, kind: "file", options: [] }] };
        }
        await uploadTo(body(run.page).locator(`[data-jf-key="${field.key}"]`), file);
        if (step.what === "cv") run.cvUploaded = true;
        record(run, { question: field.label, answer: file.split("/").pop()!, source: step.what === "cv" ? "cv" : "screening" });
        break;
      }
      case "submit": {
        const el = await locate(run.page, step.target);
        if (!el) return fail(`no "${step.target.name}" button to submit with`);
        const expect = step.expect ?? rule.steps.slice(i + 1).find((s) => s.action === "expect")?.text;
        return await submit(run, el, expect ? pattern(expect) : undefined);
      }
      case "expect":
        if (!(await run.page.getByText(pattern(step.text)).first().isVisible().catch(() => false))) {
          await shot(run, `step-${run.step}-expected`);
          return fail(`"${step.text}" isn't on the page`);
        }
        break;
    }
  }
  return { status: "rule_failed", step: rule.steps.length, reason: "the steps ended without a submit" };
}

/**
 * Built-in rules for systems whose application is one predictable page. Names match
 * English and Spanish. The cookie banner and the "Apply" tab/link are optional.
 */
const APPLY_OPEN = "^(apply( now| for this (job|position))?|application|postular(me)?|aplicar)$";
const SUBMIT = "^(submit( application)?|enviar( postulaci[oó]n| solicitud)?|postular(me)?)$";
export const BUILTIN_RULES: Rule[] = (["greenhouse", "lever", "ashby"] as const).map((system) => ({
  id: `builtin:${system}`,
  domain: null,
  system,
  status: "active",
  source: "builtin",
  steps: [
    { action: "dismissCookies" },
    { action: "click", target: { name: APPLY_OPEN }, optional: true },
    { action: "fill" },
    { action: "submit", target: { role: "button", name: SUBMIT } },
  ],
}));

/** Where rules live: the database in the app, memory in tests. */
export interface RuleStore {
  /** Rules for this host or system; drafts only when they may be tried (dry runs). */
  find(q: { domain: string; system: ApplySystem; includeDrafts: boolean }): Promise<Rule[]>;
  /** A rule the AI got through with, as a draft for that host. */
  save(rule: { domain: string; system: ApplySystem; steps: RuleStep[] }): Promise<void>;
  /** How a rule did: a dry-run success activates a draft, 3 failures in a row disable it. */
  report(id: string, ok: boolean, opts: { dryRun: boolean; error?: string }): Promise<void>;
}

export function dbRuleStore(db: Db): RuleStore {
  return {
    async find({ domain, system, includeDrafts }) {
      const rows = await db
        .select()
        .from(applyRule)
        .where(
          and(
            or(eq(applyRule.domain, domain), and(isNull(applyRule.domain), eq(applyRule.system, system))),
            inArray(applyRule.status, includeDrafts ? ["active", "draft"] : ["active"]),
          ),
        )
        // Host-specific before system-wide, proven before new.
        .orderBy(sql`${applyRule.domain} is null`, desc(applyRule.worked), desc(applyRule.learnedAt));
      return rows.flatMap((r) => {
        const steps = z.array(RuleStep).safeParse(r.steps);
        return steps.success ? [{ id: r.id, domain: r.domain, system: r.system, steps: steps.data, status: r.status, source: r.source === "builtin" ? "builtin" : "ai" } satisfies Rule] : [];
      });
    },
    async save({ domain, system, steps }) {
      await db.insert(applyRule).values({ domain, system, steps, status: "draft", source: "ai" });
    },
    async report(id, ok, { dryRun, error }) {
      if (id.startsWith("builtin:")) return;
      if (ok) {
        await db
          .update(applyRule)
          .set({
            worked: sql`${applyRule.worked} + 1`,
            failedInARow: 0,
            lastError: null,
            lastUsedAt: new Date(),
            ...(dryRun ? { status: sql`case when ${applyRule.status} = 'draft' then 'active'::apply_rule_status else ${applyRule.status} end` } : {}),
          })
          .where(eq(applyRule.id, id));
      } else {
        await db
          .update(applyRule)
          .set({
            failed: sql`${applyRule.failed} + 1`,
            failedInARow: sql`${applyRule.failedInARow} + 1`,
            lastError: error?.slice(0, 500) ?? null,
            lastUsedAt: new Date(),
            status: sql`case when ${applyRule.failedInARow} + 1 >= 3 then 'disabled'::apply_rule_status else ${applyRule.status} end`,
          })
          .where(eq(applyRule.id, id));
      }
    },
  };
}

/** The same rules in memory (tests). */
export function memoryRuleStore(initial: Rule[] = []): RuleStore & { rules: (Rule & { worked: number; failedInARow: number })[] } {
  const rules = initial.map((r) => ({ ...r, worked: 0, failedInARow: 0 }));
  return {
    rules,
    async find({ domain, system, includeDrafts }) {
      return rules.filter(
        (r) => (r.domain === domain || (r.domain === null && r.system === system)) && (r.status === "active" || (includeDrafts && r.status === "draft")),
      );
    },
    async save({ domain, system, steps }) {
      rules.push({ id: `mem-${rules.length + 1}`, domain, system, steps, status: "draft", source: "ai", worked: 0, failedInARow: 0 });
    },
    async report(id, ok, { dryRun }) {
      const r = rules.find((x) => x.id === id);
      if (!r) return;
      if (ok) {
        r.worked++;
        r.failedInARow = 0;
        if (dryRun && r.status === "draft") r.status = "active";
      } else if (++r.failedInARow >= 3) {
        r.status = "disabled";
      }
    },
  };
}
