import { existsSync } from "node:fs";
import path from "node:path";
import { totalYearsOfExperience, type Profile, type ScreeningAnswer } from "@jf/core";
import type { LlmProvider, LlmStep } from "@jf/core/llm";
import type { FormAnswer } from "@jf/db";
import { z } from "zod";
import { DOCUMENT_PREFIX, documentsDir } from "./storage.ts";

export type FieldKind = "text" | "number" | "textarea" | "select" | "radio" | "checkbox" | "file" | "typeahead";

/** A form field as read from the page. */
export interface FormField {
  /** Stable within one form step; used to find the element again. */
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Choices for select / radio / checkbox groups. */
  options: string[];
  /** What's already filled in (LinkedIn pre-fills contact details). */
  value: string;
  /** The most characters the field takes, when it says. */
  maxLength?: number;
  /** The text around it on the page, to check the label against. */
  context?: string;
  /** The form or search box it sits in, as that names itself ("Newsletter Form"). */
  scope?: string;
}

const CONSENT =
  /\b(accept|agree|consent|acepto|aceptar|consiento|autorizo|doy mi consentimiento|j'accepte|accepte|consens|aceito|concordo)\b.*\b(terms|conditions|privacy|data|t[eé]rminos|condiciones|privacidad|datos|pol[ií]tica|politique|confidentialit[ée]|donn[ée]es|termos|privacidade|dados)/i;

export type Resolution =
  | { key: string; value: string; source: FormAnswer["source"]; basis?: string }
  /**
   * No truthful answer; a required field with this stops the application. `misread`: the
   * question doesn't fit the field (a name asked as Yes/No), so the form was read wrong and
   * it's not a question for you.
   */
  | { key: string; value: null; reason: string; misread?: boolean };

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9+#. ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const STOPWORDS = new Set(
  "a an the of in on at to for with and or do does you your are is have has be will would how many what which this that please our from de del la el en los las y o tu su con para que cual cuantos".split(" "),
);
const words = (s: string) => new Set(norm(s).split(" ").filter((w) => w && !STOPWORDS.has(w)));

/** Word overlap between two questions, 0–1 (Jaccard on content words). */
export function similarity(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared);
}

/** The saved screening answer for a question, if one clearly matches. */
export function matchScreening(label: string, answers: ScreeningAnswer[]): ScreeningAnswer | null {
  let best: { a: ScreeningAnswer; score: number } | null = null;
  for (const a of answers) {
    const score = Math.max(...[a.question, ...a.aliases].map((q) => (norm(q) === norm(label) ? 1 : similarity(q, label))));
    if (!best || score > best.score) best = { a, score };
  }
  return best && best.score >= 0.6 ? best.a : null;
}

/** The option that best matches a desired answer ("Yes" → "Yes", "3" → "3-5 years"…). */
export function pickOption(options: string[], wanted: string): string | null {
  const w = norm(wanted);
  const exact = options.find((o) => norm(o) === w);
  if (exact) return exact;
  const yes = /^(yes|si|true)$/.test(w);
  const no = /^(no|false)$/.test(w);
  if (yes || no) return options.find((o) => (yes ? /^(yes|si)\b/ : /^no\b/).test(norm(o))) ?? null;
  const n = Number(w);
  if (Number.isFinite(n)) {
    // Ranges like "3-5", "1 to 2 years", "10+".
    for (const o of options) {
      const nums = norm(o).match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
      if (nums.length >= 2 && n >= nums[0]! && n <= nums[1]!) return o;
      if (nums.length === 1 && /\+|or more|more than|mas de/.test(norm(o)) && n >= nums[0]!) return o;
      if (nums.length === 1 && nums[0] === n) return o;
    }
  }
  return options.find((o) => norm(o).includes(w) || w.includes(norm(o))) ?? null;
}

/** Contact and profile-link fields answered straight from the profile. */
function contactAnswer(f: FormField, p: Profile): string | null {
  const l = norm(f.label);
  const [first, ...rest] = p.basics.name.trim().split(/\s+/);
  const link = (re: RegExp) => p.basics.links.find((x) => re.test(x.label) || re.test(x.url))?.url ?? null;
  // English, Spanish, French ("Prénom", "Nom", "Courriel") and Portuguese ("Nome completo", "Sobrenome").
  if (/\be ?mail\b|correo|courriel/.test(l)) return p.basics.email;
  if (/country code|codigo del? pais/.test(l)) return null;
  if (/\b(mobile|phone|telefono|celular|telephone|portable|telefone)\b/.test(l)) return p.basics.phone ?? null;
  if (/^(first name|given name|nombre|prenom|primeiro nome)$/.test(l)) return first ?? null;
  if (/^(last name|family name|surname|apellidos?|nom|nom de famille|sobrenome|apelido)$/.test(l)) return rest.join(" ") || null;
  if (/^(applicant )?(full name|name|nombre completo|nom complet|nome completo|nome)$/.test(l)) return p.basics.name;
  if (/\b(city|location|ciudad|ubicacion|ville|localisation|cidade|localizacao)\b/.test(l) && !/relocat/.test(l)) return p.basics.location ?? null;
  if (/linkedin/.test(l) && /(url|profile|perfil)/.test(l)) return link(/linkedin/i);
  if (/github/.test(l)) return link(/github/i);
  // Easy Apply is the only caller so far: the posting was found and applied to on LinkedIn.
  if (/how did you (hear|find|learn)|where did you (hear|find|see)|como (te enteraste|nos conociste|conociste)|donde (viste|encontraste)/.test(l)) {
    return "LinkedIn";
  }
  if (/(portfolio|website|personal site|sitio web)/.test(l)) return link(/portfolio|website|site|web/i) ?? link(/github/i);
  return null;
}

const AiAnswers = z.object({
  answers: z.array(
    z.object({
      key: z.string(),
      /** Exact option text for choice fields; digits only for number fields; null when the facts don't say. */
      value: z.string().nullable(),
      basis: z.string().describe("Which fact the answer rests on, or why it's unknown"),
      misread: z.boolean().describe("True when the question can't be what this field asks (it doesn't fit the field's type or options) and the context doesn't say what it really asks"),
    }),
  ),
});

const ANSWER_SYSTEM = `You fill in job application forms for a candidate, using ONLY the facts provided.
Rules:
- Never invent experience, skills, certifications, legal status, salary or availability. Wrong answers are visible to employers.
- Work authorization, visa/sponsorship, relocation, salary, notice period, start date, security clearance, disability, gender, ethnicity, veteran status: answer only from the candidate's saved answers; otherwise value = null.
- "How many years of experience with X": add up the candidate's dated experiences that use X (rounded down to whole years). If X appears nowhere in the facts, answer "0".
- Language proficiency: use the languages listed.
- For choice fields, value must be exactly one of the options given. For number fields, digits only.
- A field with maxLength takes at most that many characters: write the answer to fit (e.g. a salary as "1500 USD", not a sentence).
- Yes/no about having a skill or degree: "Yes" only if the facts show it.
- Open questions about the candidate's work ("Describe a project…", "Tell us about a time…", "How do you use…", "What is the most challenging…", "Do you have knowledge of…" as free text): write the answer as the candidate, in first person and in the question's language, 60–180 words. Build it only from the experiences, bullets, projects and skills above: pick the most relevant real experience, and name the company, technologies and results as the facts state them. Don't add numbers, tools, events or opinions the facts don't contain; describing how a listed technology works is fine, claiming work that isn't listed is not. Lead with professional experience when it fits, projects otherwise. Answer what is asked, confidently, from the strongest relevant facts: no disclaimers, apologies or comments on the candidate's seniority or what they haven't done (leaving something out is honest; volunteering weaknesses only hurts). value = null only when nothing in the facts relates to the question.
- Something only the candidate can supply (a link to a video or recording, a file, references, a portfolio not in the facts): value = null.
- Short factual fields: if unsure, value = null. Leaving a field for the candidate is always acceptable; a false answer is not.
- The question was read from the page by a program and can be wrong. Check it fits the field: its type and options, and the page text in "context". If it can't be what the field asks (a name, email or phone asked as Yes/No, options unrelated to the question), work out from "context" what the field really asks and answer that (e.g. a lone checkbox beside "I agree to the Terms of Service" is "Yes"). If the context doesn't make it clear either, value = null and misread = true. Otherwise misread = false.`;

/** Everything the profile says, as plain lines for a prompt. */
export function facts(p: Profile): string {
  const lines = [
    `Name: ${p.basics.name}`,
    p.basics.location && `Location: ${p.basics.location}`,
    `Headline: ${p.basics.headline}`,
    `Total professional experience: ${totalYearsOfExperience(p)} years`,
    "Experience:",
    ...p.experiences.map((e) => {
      const skills = [...new Set(e.bullets.flatMap((b) => b.skills))];
      return `- ${e.title} at ${e.company}, ${e.start} to ${e.end ?? "present"}${skills.length ? `; used: ${skills.join(", ")}` : ""}\n${e.bullets.map((b) => `  • ${b.text}`).join("\n")}`;
    }),
    p.projects.length ? "Projects:" : "",
    ...p.projects.map((x) => `- ${x.name}: ${x.description}${x.skills.length ? ` (${x.skills.join(", ")})` : ""}`),
    "Skills:",
    ...p.skills.map((s) => `- ${s.name}${s.level ? ` (${s.level})` : ""}${s.years != null ? `, ${s.years} years` : ""}`),
    "Education:",
    ...p.education.map((e) => `- ${e.degree}${e.field ? `, ${e.field}` : ""} — ${e.institution}${e.end ? ` (${e.end})` : ""}`),
    "Languages:",
    ...p.languages.map((l) => `- ${l.name}: ${l.level}`),
    p.certifications.length ? "Certifications:" : "",
    ...p.certifications.map((c) => `- ${c.name}${c.issuer ? ` (${c.issuer})` : ""}`),
    "Saved answers to common questions:",
    ...(textAnswers(p).length ? textAnswers(p).map((a) => `- ${a.question}: ${a.answer}`) : ["(none)"]),
  ];
  return lines.filter(Boolean).join("\n");
}

/**
 * Answers form fields from your profile only: contact details, then saved screening
 * answers, then one AI call for whatever is left. What LinkedIn pre-filled (from your
 * account or earlier applications) is ignored and overwritten, so every answer has a
 * source in your profile. Anything without a truthful answer comes back with value null.
 */
export async function answerFields(
  fields: FormField[],
  ctx: { profile: Profile; llm: LlmProvider; job: { title: string; company: string }; step?: LlmStep },
): Promise<Resolution[]> {
  const out = new Map<string, Resolution>();
  const rest: FormField[] = [];

  // Phone split into a country-code dropdown ("Argentina (+54)") and the number: pick the
  // option whose code starts the profile's phone, and give the number field the rest.
  const phone = ctx.profile.basics.phone?.replace(/[^\d+]/g, "");
  const codeField = fields.find((f) => /country code|c[oó]digo del? pa[ií]s/i.test(f.label) && f.options.length);
  const code = phone?.startsWith("+") && codeField ? countryCode(codeField.options, phone) : null;
  if (codeField && code) out.set(codeField.key, { key: codeField.key, value: code.option, source: "contact" });

  for (const f of fields) {
    if (f.kind === "file" || out.has(f.key)) continue; // the CV upload is handled by the filler
    if (code && phone && /\b(mobile|phone|telefono|teléfono|celular)\b/i.test(f.label) && !f.options.length) {
      out.set(f.key, { key: f.key, value: phone.slice(code.digits.length + 1), source: "contact" });
      continue;
    }
    // A lone "I accept the terms / privacy policy" box: applying means accepting it.
    if (f.kind === "checkbox" && f.options.join() === "Yes,No" && CONSENT.test(f.label)) {
      out.set(f.key, { key: f.key, value: "Yes", source: "screening", basis: "Accepting the site's terms to apply" });
      continue;
    }
    const contact = contactAnswer(f, ctx.profile);
    if (contact) {
      const v = f.options.length ? pickOption(f.options, contact) : contact;
      if (v) {
        out.set(f.key, { key: f.key, value: v, source: "contact" });
        continue;
      }
    }
    const saved = matchScreening(f.label, textAnswers(ctx.profile));
    if (saved) {
      const v = f.options.length ? pickOption(f.options, saved.answer) : saved.answer;
      if (v) {
        out.set(f.key, { key: f.key, value: v, source: "screening", basis: saved.question });
        continue;
      }
    }
    rest.push(f);
  }

  if (rest.length) {
    const res = await ctx.llm.generateObject({
      task: "answer",
      step: ctx.step ?? "answer-form",
      system: ANSWER_SYSTEM,
      prompt: [
        `Job: ${ctx.job.title} at ${ctx.job.company}`,
        "",
        "Candidate facts:",
        facts(ctx.profile),
        "",
        "Fields to fill (JSON):",
        JSON.stringify(
          rest.map((f) => ({ key: f.key, question: f.label, type: f.kind, options: f.options.length ? f.options : undefined, maxLength: f.maxLength, context: f.context || undefined })),
        ),
      ].join("\n"),
      schema: AiAnswers,
      schemaName: "form_answers",
      // Room for several written answers.
      maxTokens: 6000,
    });
    for (const f of rest) {
      const a = res.object.answers.find((x) => x.key === f.key);
      if (!a?.value) {
        out.set(f.key, { key: f.key, value: null, reason: a?.basis || "no answer in your profile", ...(a?.misread && { misread: true }) });
        continue;
      }
      // Hold the model to the field's shape: real options, real numbers.
      const value = f.options.length ? pickOption(f.options, a.value) : f.kind === "number" ? (a.value.match(/\d+(\.\d+)?/)?.[0] ?? null) : a.value;
      out.set(f.key, value ? { key: f.key, value, source: "ai", basis: a.basis } : { key: f.key, value: null, reason: `answer "${a.value}" doesn't fit the field` });
    }
  }
  await fitLengths(fields, out, ctx);
  return fields.filter((f) => out.has(f.key)).map((f) => out.get(f.key)!);
}

const Shortened = z.object({ answers: z.array(z.object({ key: z.string(), value: z.string() })) });

/**
 * Answers longer than their field takes (a saved answer, or the model ignoring the limit):
 * shortened by the AI, keeping the meaning. One still too long is left to you.
 */
async function fitLengths(fields: FormField[], out: Map<string, Resolution>, ctx: { llm: LlmProvider; step?: LlmStep }) {
  const long = fields.filter((f) => {
    const r = out.get(f.key);
    return f.maxLength && !f.options.length && r?.value && r.value.length > f.maxLength;
  });
  if (!long.length) return;
  const res = await ctx.llm
    .generateObject({
      task: "answer",
      step: ctx.step ?? "answer-form",
      system: "You shorten answers on a job application form so each fits its field's character limit. Keep the meaning and every fact (numbers, currency, names); drop filler words; never add anything.",
      prompt: JSON.stringify(long.map((f) => ({ key: f.key, question: f.label, answer: out.get(f.key)!.value, maxLength: f.maxLength }))),
      schema: Shortened,
      schemaName: "shortened_answers",
      maxTokens: 2000,
    })
    .catch(() => null);
  for (const f of long) {
    const r = out.get(f.key)! as Extract<Resolution, { value: string }>;
    const short = res?.object.answers.find((a) => a.key === f.key)?.value.trim();
    out.set(
      f.key,
      short && short.length <= f.maxLength!
        ? { ...r, value: short }
        : { key: f.key, value: null, reason: `the answer "${r.value}" is longer than the ${f.maxLength} characters the field takes` },
    );
  }
}

/** The country-code option ("Argentina (+54)") whose code starts `phone` ("+549…"); the longest code wins. */
export function countryCode(options: string[], phone: string): { option: string; digits: string } | null {
  let best: { option: string; digits: string } | null = null;
  for (const option of options) {
    const digits = option.match(/\+\s?(\d{1,4})/)?.[1];
    if (digits && phone.startsWith(`+${digits}`) && (!best || digits.length > best.digits.length)) best = { option, digits };
  }
  return best;
}

/** Saved answers that are text, not uploaded documents ("file:…"). */
const textAnswers = (p: Profile) => p.screeningAnswers.filter((a) => !a.answer.startsWith(DOCUMENT_PREFIX));

/** The saved document for an upload question, as a path, or null. */
export async function documentFor(question: string, p: Profile): Promise<string | null> {
  const saved = matchScreening(
    question,
    p.screeningAnswers.filter((a) => a.answer.startsWith(DOCUMENT_PREFIX)),
  );
  if (!saved) return null;
  const file = path.join(await documentsDir(), path.basename(saved.answer.slice(DOCUMENT_PREFIX.length)));
  return existsSync(file) ? file : null;
}

/**
 * The typeahead suggestion that best matches what you'd write ("Lujan, Buenos Aires" →
 * "Luján, Provincia de Buenos Aires, Argentina"): accent- and case-insensitive, every word
 * of the answer must appear, and the shortest such suggestion wins (the least extra).
 */
export function bestSuggestion(suggestions: string[], wanted: string): string | null {
  const w = [...words(wanted)];
  if (!w.length) return null;
  const fits = suggestions.filter((s) => {
    const have = words(s);
    return w.every((x) => have.has(x));
  });
  return fits.sort((a, b) => a.length - b.length)[0] ?? null;
}

/**
 * Why a step stops, from its answers: required fields with no truthful answer become
 * questions for you, and fields read wrong (misread) don't: no answer of yours could fit
 * them. Null when nothing required is left.
 */
export function stopFor(fields: FormField[], resolved: Resolution[]): { reason: string; questions?: { question: string; kind: FieldKind; options: string[] }[] } | null {
  const stopped = resolved.filter((r): r is Extract<Resolution, { value: null }> => r.value === null && !!fields.find((f) => f.key === r.key)?.required);
  if (!stopped.length) return null;
  const field = (key: string) => fields.find((f) => f.key === key)!;
  const questions = stopped.filter((r) => !r.misread).map((r) => ({ question: field(r.key).label, kind: field(r.key).kind, options: field(r.key).options }));
  const misread = stopped.filter((r) => r.misread).map((r) => `"${field(r.key).label}" (a ${field(r.key).kind} field)`);
  const parts = [
    questions.length && `No truthful answer in your profile for: ${questions.map((q) => q.question).join("; ")}`,
    misread.length && `It couldn't make sense of ${misread.join(", ")} on this form, so it stopped instead of guessing; finish the form on the site`,
  ].filter(Boolean);
  return { reason: parts.join(". "), ...(questions.length && { questions }) };
}
