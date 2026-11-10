import { z } from "zod";

/**
 * What the LLM returns. It only *references* profile items by id; the free-text
 * fields (headline, summary, rewrites) are checked by `validateTailorPlan`.
 * No string-format/length constraints: this is a structured-output schema.
 */
export const TailorPlan = z.object({
  headline: z.string().describe("Professional headline tuned to the role, using only profile facts"),
  summary: z.string().describe("2-4 sentence summary using only profile facts"),
  experiences: z
    .array(
      z.object({
        id: z.string(),
        bulletIds: z.array(z.string()).describe("Most relevant bullets of this experience, in display order"),
      }),
    )
    .describe("Every experience id from the profile, each with its selected bullets"),
  projectIds: z.array(z.string()).describe("Relevant projects, most relevant first"),
  skillIds: z.array(z.string()).describe("Relevant skills, most relevant first"),
  rewrites: z
    .array(z.object({ bulletId: z.string(), text: z.string() }))
    .describe("Optional rephrasings of selected bullets; same facts, wording aimed at the role"),
});
export type TailorPlan = z.infer<typeof TailorPlan>;
