import type { LlmProvider } from "@jf/core/llm";
import { z } from "zod";

/**
 * A look at the page right after Submit, when it shows neither a confirmation the code
 * recognises nor a "required" message it can read: the AI reads the screenshot and says
 * what the page says. Only for deciding what to do next; answers still come from the profile.
 */
export const PageCheck = z.object({
  state: z
    .enum(["sent", "fields", "captcha", "other", "unknown"])
    .describe(
      "sent: the page says the application was received. fields: the form is still there and marks fields as missing or wrong. captcha: a captcha or 'are you human' check. other: some other message (an error, an account wall). unknown: can't tell",
    ),
  fields: z.array(z.string()).describe("For fields: each marked field's label as the page shows it; otherwise empty"),
  message: z.string().describe("What the page says, quoted or close to it, in one sentence"),
});
export type PageCheck = z.infer<typeof PageCheck>;

const CHECK_SYSTEM = `You look at a screenshot of a job application page, taken right after the Submit button was pressed.
Say what the page shows. Only "sent" when the page clearly says the application was received or submitted (a thank-you or confirmation message, in any language); a page that still shows the filled form is not sent. For "fields", list every field the page marks as missing or wrong (red borders, "required", "invalid" messages next to it), with the label exactly as shown. Don't guess: when you can't tell, say unknown.`;

export async function checkPage(llm: LlmProvider, screenshot: string, labels: string[]): Promise<PageCheck> {
  const res = await llm.generateObject({
    task: "answer",
    step: "check-page",
    system: CHECK_SYSTEM,
    prompt: labels.length ? `The form's fields, as read from the page: ${JSON.stringify(labels)}` : "No form fields could be read from the page.",
    images: [screenshot],
    schema: PageCheck,
    schemaName: "page_check",
    maxTokens: 1000,
  });
  return res.object;
}
