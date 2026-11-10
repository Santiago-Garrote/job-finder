import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CvDocument } from "@jf/core";

const run = promisify(execFile);

// One static `new URL(..., import.meta.url)` per template so bundlers (Next/Turbopack) ship
// exactly that file as an asset. An indexed lookup makes them trace the whole project.
const TEMPLATES = {
  classic: () => readFile(new URL("../templates/classic.typ", import.meta.url)),
} as const;

export type TemplateName = keyof typeof TEMPLATES;
export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as TemplateName[];

export interface RenderOptions {
  template?: TemplateName;
  /** Document language for headings and hyphenation: "en" or "es". */
  lang?: string;
  /** Typst binary; defaults to `typst` on PATH (provided by the nix devShell / Docker image). */
  typstBin?: string;
}

/** Render a CV document to PDF bytes with Typst. */
export async function renderCvPdf(doc: CvDocument, opts: RenderOptions = {}): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "jf-cv-"));
  try {
    await writeFile(path.join(dir, "cv.typ"), await TEMPLATES[opts.template ?? "classic"]());
    await writeFile(path.join(dir, "cv.json"), JSON.stringify({ ...doc, lang: opts.lang ?? "en" }));
    await run(opts.typstBin ?? "typst", ["compile", "cv.typ", "cv.pdf"], { cwd: dir });
    return await readFile(path.join(dir, "cv.pdf"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
