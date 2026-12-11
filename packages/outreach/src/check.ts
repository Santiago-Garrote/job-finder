import { extractNumbers } from "@jf/core";
import type { MessageIssue } from "@jf/db";

/**
 * The rules every outbound message passes before it can go, the same idea as the CV
 * truth check: nothing that isn't backed by the campaign's facts or the target's
 * research, and nothing that reads like a template. Pure: text in, issues out.
 */
export interface CheckContext {
  /** first, followup or reply. */
  kind: "first" | "followup" | "reply";
  /** What may be claimed: the campaign's facts, goal and guidelines. */
  facts: string;
  /** What's known about the target (research notes, name, org, person). */
  about: string;
  /** Things the message may also quote: links, the signature, the message it answers. */
  extra?: string;
}

const WORD_LIMIT: Record<CheckContext["kind"], number> = { first: 150, followup: 90, reply: 220 };

/** Corporate filler that gives a mail merge away. */
const FILLER =
  /\b(i hope (this|my) (e-?mail|message) finds you well|hope you('re| are) (doing )?well|synerg(y|ies)|leverag(e|ing)|cutting[- ]edge|game[- ]chang(er|ing)|revolutioni[sz]e|best[- ]in[- ]class|world[- ]class|seamless(ly)?|touch base|circle back|innovative solution|state[- ]of[- ]the[- ]art|take (your|it) to the next level|espero que (este (correo|mensaje)|te encuentres bien)|soluci[oó]n innovadora|de vanguardia|llevar (tu|su) (negocio|empresa) al siguiente nivel)\b/i;

/** A follow-up gives an easy way out: "tell me if it's not for you and I'll stop". */
const WAY_OUT =
  /\b(not (a fit|for you|interested|relevant|the right)|no (worries|problem)|(tell|let) me (know )?(if|and)|just (say|reply)|i('ll| will) (stop|not (write|email|bother))|won'?t (write|email|bother)|no (es|te|le) (interesa|para (vos|ti|usted))|dec[ií](me|rme|s) que no|av[ií]same|dej(o|ar[eé]) de escribir|no (te|le) escribo m[aá]s)\b/i;

/** Signals the target must never learn you saw. */
const TRACKING =
  /\b(saw|noticed|see|seen) (that )?you('ve| have)? (opened|visited|checked|looked at|read|clicked|viewed|were on)|you (opened|visited|clicked|viewed) (my|the|our)|vi que (abriste|entraste|visitaste|le[ií]ste|miraste)|not[eé] que (abriste|entraste|visitaste)/i;

const PLACEHOLDER = /\[[A-Z][^\]\n]{0,40}\]|\{\{|\}\}|<(name|company|first ?name)>|\bXXX\b|\bTODO\b/i;

/** Capitalised words that aren't names. */
const COMMON = new Set(
  (
    "i hi hello hey dear thanks thank best regards cheers ok yes no the a an and or but if so it its this that these those my your our we you they he she " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "hola gracias saludos buen buenos buenas dia dias tardes estimado estimada abrazo lunes martes miercoles miércoles jueves viernes sabado sábado domingo " +
    "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre ps p.s also just quick sorry happy great sure perfect " +
    "ai api saas crm erp b2b b2c ceo cto coo cfo founder co-founder ux ui pdf url email e-mail linkedin whatsapp zoom google meet calendly"
  ).split(/\s+/),
);

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Durations and times ("15 minutes", "2 semanas", "10am") are the message's own asks, not claims. */
const TIME_PHRASE = /\b\d+(?:[.,]\d+)?\s*(?:-|–|to|a)?\s*\d*\s*(?:min(?:ute)?s?|minutos?|h(?:ou)?rs?|horas?|days?|d[ií]as?|weeks?|semanas?|am|pm|hs)\b/gi;

export function checkMessage(text: string, ctx: CheckContext): MessageIssue[] {
  const issues: MessageIssue[] = [];
  const known = `${ctx.facts}\n${ctx.about}\n${ctx.extra ?? ""}`;
  // URLs are checked as a whole below; their parts are neither numbers nor names.
  const urls = text.match(/https?:\/\/\S+/g) ?? [];
  const prose = text.replace(/https?:\/\/\S+/g, " ").replace(/\S+@\S+\.\S+/g, " ");

  if (/;/.test(prose)) issues.push({ kind: "semicolon", detail: "Uses a semicolon. Split it into two sentences." });

  const filler = prose.match(FILLER);
  if (filler) issues.push({ kind: "filler", detail: `"${filler[0]}" reads like a template.` });

  const words = prose.split(/\s+/).filter(Boolean).length;
  if (words > WORD_LIMIT[ctx.kind]) issues.push({ kind: "too_long", detail: `${words} words; keep a ${ctx.kind} under ${WORD_LIMIT[ctx.kind]}.` });

  if (ctx.kind === "followup" && !WAY_OUT.test(prose)) issues.push({ kind: "no_way_out", detail: "A follow-up has to say they can tell you no and you'll stop." });

  const tracked = prose.match(TRACKING);
  if (tracked) issues.push({ kind: "reveals_tracking", detail: `"${tracked[0]}" tells them you saw what they did.` });

  const placeholder = text.match(PLACEHOLDER);
  if (placeholder) issues.push({ kind: "placeholder", detail: `Left a placeholder: ${placeholder[0]}` });

  const knownNumbers = new Set(extractNumbers(known));
  const claimed = extractNumbers(prose.replace(TIME_PHRASE, " ")).filter((n) => !knownNumbers.has(n));
  for (const n of [...new Set(claimed)]) issues.push({ kind: "new_number", detail: `"${n}" isn't in the facts or the research.` });

  const knownFolded = fold(known);
  for (const url of urls) {
    const bare = url.replace(/[).,!?]+$/, "");
    if (!knownFolded.includes(fold(bare).replace(/\/$/, ""))) issues.push({ kind: "new_name", detail: `The link ${bare} isn't in the facts, the research or the material.` });
  }
  for (const name of newNames(prose, knownFolded)) issues.push({ kind: "new_name", detail: `"${name}" isn't in the facts or the research.` });
  return issues;
}

/**
 * Capitalised words in the middle of a sentence that the facts and the research never
 * mention: a client, a tool or a person the AI made up. Sentence openers are skipped
 * (any word can start a sentence).
 */
function newNames(prose: string, knownFolded: string): string[] {
  const found = new Set<string>();
  for (const sentence of prose.split(/(?<=[.!?:])\s+|\n+/)) {
    const tokens = sentence.trim().split(/\s+/);
    tokens.forEach((raw, i) => {
      if (i === 0) return;
      // "I'll" is "I"; "Acme's" is "Acme".
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").split(/['’]/)[0]!;
      if (word.length < 2 || !/^\p{Lu}/u.test(word)) return;
      const f = fold(word);
      if (COMMON.has(f) || knownFolded.includes(f)) return;
      found.add(word);
    });
  }
  return [...found];
}

/** One line per issue, for the AI's rewrite and the UI. */
export const describeIssues = (issues: MessageIssue[]) => issues.map((i) => `- ${i.detail}`).join("\n");
