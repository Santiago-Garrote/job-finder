/** Inline by default (for the preview iframe); `?download` to save. */
export function pdfResponse(pdf: Buffer, filename: string, req: Request) {
  const disposition = new URL(req.url).searchParams.has("download") ? "attachment" : "inline";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "cache-control": "no-store",
    },
  });
}
