import { z } from "zod";
import type { LlmProvider } from "./llm/types.ts";

const Classified = z.object({
  skills: z.array(z.object({ name: z.string(), category: z.string() })),
});

const CLASSIFY_SYSTEM = `You group a software professional's skills into CV categories.
Use the existing categories whenever a skill fits one. Add a new category only when none fits; keep category names short, in English, Title Case, plural where natural ("Languages", "Frameworks", "Databases", "Cloud", "Tools", "Testing", "Practices", "Soft Skills").
Return every skill given, with its name exactly as written. Only assign a category: never judge level or experience.`;

/**
 * Categories for skills that have none, reusing `existing` where they fit. Returns
 * name → category for the skills it could place; names are matched back exactly.
 */
export async function classifySkills(
  llm: LlmProvider,
  input: { skills: string[]; existing: string[] },
): Promise<Map<string, string>> {
  const res = await llm.generateObject({
    task: "import",
    step: "skill-categories",
    system: CLASSIFY_SYSTEM,
    prompt: [
      `Existing categories: ${input.existing.length ? input.existing.join(", ") : "(none)"}`,
      "",
      "Skills to categorize:",
      ...input.skills.map((s) => `- ${s}`),
    ].join("\n"),
    schema: Classified,
    schemaName: "skill_categories",
    maxTokens: 8000,
  });
  const wanted = new Set(input.skills);
  // Reuse an existing category's exact spelling when the model varies its case.
  const canonical = new Map(input.existing.map((c) => [c.toLowerCase(), c]));
  const out = new Map<string, string>();
  for (const { name, category } of res.object.skills) {
    const c = category.trim();
    if (!wanted.has(name) || !c) continue;
    out.set(name, canonical.get(c.toLowerCase()) ?? c);
  }
  return out;
}
