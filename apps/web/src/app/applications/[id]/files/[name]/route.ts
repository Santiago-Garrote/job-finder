import { readFile } from "node:fs/promises";
import path from "node:path";
import { applicationDir } from "@jf/apply";

/** Screenshots (and the uploaded CV) of one application. */
export async function GET(_req: Request, ctx: RouteContext<"/applications/[id]/files/[name]">) {
  const { id, name } = await ctx.params;
  const file = decodeURIComponent(name);
  // Only plain file names inside the application's own directory.
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^[\w .-]+\.(png|pdf)$/.test(file) || file.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const body = await readFile(path.join(await applicationDir(id), file));
    return new Response(new Uint8Array(body), {
      headers: { "content-type": file.endsWith(".pdf") ? "application/pdf" : "image/png", "cache-control": "private, max-age=3600" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
