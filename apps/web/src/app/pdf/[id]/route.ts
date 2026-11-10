import { renderCvPdf } from "@jf/cv";
import { loadCv } from "@/server/queries";
import { pdfResponse } from "../respond";

export async function GET(req: Request, ctx: RouteContext<"/pdf/[id]">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const row = await loadCv(id);
  if (!row) return new Response("Not found", { status: 404 });
  const pdf = await renderCvPdf(row.cv.document, { lang: row.cv.lang });
  const name = row.cv.document.basics.name;
  return pdfResponse(pdf, `${name} - CV${row.job ? ` - ${row.job.company}` : ""}.pdf`, req);
}
