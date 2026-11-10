import "server-only";
import type { RunEvent } from "@/lib/run-events";

/**
 * Run `fn`, streaming every event it emits as NDJSON. Errors become a final `error` event.
 * If the page is closed the run keeps going; its events are just dropped.
 */
export function streamRun(fn: (emit: (e: RunEvent) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: RunEvent) => {
        if (open) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      };
      try {
        await fn(emit);
      } catch (e) {
        emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        if (open) controller.close();
      }
    },
    cancel() {
      open = false;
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
