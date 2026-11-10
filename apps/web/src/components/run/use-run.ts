"use client";

import { useCallback, useState } from "react";
import type { RunEvent } from "@/lib/run-events";

/** POST a form to a streaming run endpoint and collect its events as they arrive. */
export function useRun(url: string) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [finishedAt, setFinishedAt] = useState<number | null>(null);

  const start = useCallback(
    async (formData: FormData): Promise<RunEvent | undefined> => {
      setEvents([]);
      setStartedAt(Date.now());
      setFinishedAt(null);
      let last: RunEvent | undefined;
      const push = (e: RunEvent) => {
        last = e;
        setEvents((prev) => [...prev, e]);
      };
      try {
        const res = await fetch(url, { method: "POST", body: formData });
        if (!res.ok || !res.body) {
          push({ type: "error", message: `Request failed (${res.status})` });
          return last;
        }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
            const line = buffer.slice(0, i).trim();
            buffer = buffer.slice(i + 1);
            if (line) push(JSON.parse(line) as RunEvent);
          }
        }
        if (!last || (last.type !== "done" && last.type !== "error")) {
          push({ type: "error", message: "The connection closed before the run finished." });
        }
      } catch (e) {
        push({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        setFinishedAt(Date.now());
      }
      return last;
    },
    [url],
  );

  const running = startedAt !== null && finishedAt === null;
  return { events, running, startedAt, finishedAt, start };
}
