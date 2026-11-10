import "server-only";
import type { RunEvent } from "@/lib/run-events";

/** Run `fn`, streaming every event it emits as NDJSON. Errors become a final `error` event. */
export function streamRun(fn: (emit: (e: RunEvent) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: RunEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      try {
        await fn(emit);
      } catch (e) {
        emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      // Keep reverse proxies (nginx on the home server) from buffering the stream.
      "x-accel-buffering": "no",
    },
  });
}
