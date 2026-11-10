import type { JobPosting } from "@jf/core";

/** A posting as listed by a source. Some sources only give the description on a second request. */
export type Listing = Omit<JobPosting, "description"> & { description?: string };

export interface SourceContext {
  fetch: typeof fetch;
  /** Progress messages for the live run log. */
  log: (message: string) => void;
  sleep: (ms: number) => Promise<void>;
}

export class SourceError extends Error {
  constructor(
    message: string,
    /** The source refused us for now (HTTP 429/999); stop and retry on the next run. */
    readonly throttled = false,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export async function getJson(ctx: SourceContext, url: string): Promise<unknown> {
  const res = await ctx.fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 404) throw new SourceError(`not found: ${url}`);
  if (res.status === 429) throw new SourceError(`rate limited by ${new URL(url).host}`, true);
  if (!res.ok) throw new SourceError(`HTTP ${res.status} from ${url}`);
  return res.json();
}
