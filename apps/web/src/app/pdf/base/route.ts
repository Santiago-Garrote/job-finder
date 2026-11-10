import { baseCvDocument } from "@jf/core";
import { renderCvPdf } from "@jf/cv";
import { loadValidProfile } from "@/server/queries";
import { pdfResponse } from "../respond";

/** The untailored CV: the whole profile. `?lang=es` for Spanish headings. */
export async function GET(req: Request) {
  const stored = await loadValidProfile();
  if (!stored) return new Response("No profile saved yet", { status: 404 });
  const lang = new URL(req.url).searchParams.get("lang") === "es" ? "es" : "en";
  const pdf = await renderCvPdf(baseCvDocument(stored.profile), { lang });
  return pdfResponse(pdf, `${stored.profile.basics.name} - CV.pdf`, req);
}
