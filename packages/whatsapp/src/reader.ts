import WebSocket from "ws";
import { historyScript, installScript, READY_SCRIPT, type WaEvent, type WaMessage } from "./page.ts";

/**
 * Reads WhatsApp through WhatsApp Web, the official client, open in a browser on this
 * machine (ZapZap, or any Chromium) with its DevTools port on, e.g.
 * `QTWEBENGINE_REMOTE_DEBUGGING=127.0.0.1:9222 zapzap`. It listens to the page's own
 * messages: every new one and every delivered/read change arrives the moment WhatsApp
 * Web gets it. Read only: it sends nothing, opens no chat, marks nothing read.
 */
export interface ReaderOptions {
  /** The DevTools endpoint (http://127.0.0.1:9222). */
  endpoint: string;
  /** Numbers to catch up on whenever it (re)connects: the messages already loaded for them. */
  phones: () => Promise<string[]>;
  onEvent: (e: WaEvent) => Promise<void>;
  log: (m: string) => void;
}

const BINDING = "__jfWhatsAppEvent";

/** One DevTools connection to the WhatsApp Web page. */
class Cdp {
  private n = 0;
  private pending = new Map<number, (r: { result?: unknown; error?: { message: string } }) => void>();
  readonly closed: Promise<void>;
  constructor(
    private ws: WebSocket,
    onEvent: (method: string, params: Record<string, unknown>) => void,
  ) {
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };
      if (m.id !== undefined) this.pending.get(m.id)?.(m), this.pending.delete(m.id);
      else if (m.method) onEvent(m.method, m.params ?? {});
    });
    this.closed = new Promise((r) => ws.once("close", () => r()));
  }
  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.n;
      this.pending.set(id, (r) => (r.error ? reject(new Error(r.error.message)) : resolve(r.result as T)));
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async js<T>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "page script failed");
    return r.result.value;
  }
  close() {
    this.ws.close();
  }
}

async function findPage(endpoint: string): Promise<string | null> {
  const res = await fetch(`${endpoint.replace(/\/$/, "")}/json`, { signal: AbortSignal.timeout(3000) });
  const targets = (await res.json()) as { type: string; url: string; webSocketDebuggerUrl?: string }[];
  return targets.find((t) => t.type === "page" && t.url.includes("web.whatsapp.com"))?.webSocketDebuggerUrl ?? null;
}

/**
 * Keep listening until stopped: connect, wait for WhatsApp Web to be loaded, install the
 * listener, catch up on the target numbers, then pass events on as they come. A reload of
 * the page installs it again; a closed browser is retried every minute (said once).
 */
export function watchWhatsApp(opts: ReaderOptions): () => Promise<void> {
  let stopped = false;
  let cdp: Cdp | null = null;
  let wake = () => {};
  let saidMissing = false;

  const pause = (ms: number) => new Promise<void>((r) => ((wake = r), setTimeout(r, ms)));

  const install = async (c: Cdp) => {
    for (let i = 0; i < 120 && !stopped; i++) {
      if (await c.js<boolean>(READY_SCRIPT).catch(() => false)) break;
      await pause(2000);
    }
    const r = await c.js<{ installed: boolean; chats: number }>(installScript(BINDING));
    const phones = await opts.phones();
    const history = phones.length ? await c.js<WaMessage[]>(historyScript(phones)) : [];
    history.sort((a, b) => a.t - b.t);
    for (const message of history) await opts.onEvent({ kind: "message", message, live: false }).catch((e) => opts.log(`whatsapp: ${e instanceof Error ? e.message : e}`));
    await opts.onEvent({ kind: "ready", chats: r.chats });
    opts.log(`whatsapp: listening (${r.chats} chats; caught up on ${history.length} loaded message${history.length === 1 ? "" : "s"} with your targets)`);
  };

  const run = async () => {
    while (!stopped) {
      try {
        const url = await findPage(opts.endpoint).catch(() => null);
        if (!url) {
          if (!saidMissing) opts.log(`whatsapp: WhatsApp Web isn't open with DevTools on ${opts.endpoint} (QTWEBENGINE_REMOTE_DEBUGGING=127.0.0.1:9222 zapzap); trying every minute`);
          saidMissing = true;
          await pause(60_000);
          continue;
        }
        saidMissing = false;
        // suppress_origin: ZapZap's DevTools refuses connections that send an Origin.
        const ws = new WebSocket(url, { perMessageDeflate: false, origin: undefined });
        await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
        // Events go one at a time, in order.
        let chain = Promise.resolve();
        // Runtime.enable announces the page as it is; only contexts after the first install are reloads.
        let listening = false;
        const c = new Cdp(ws, (method, params) => {
          if (method === "Runtime.bindingCalled" && params.name === BINDING) {
            const e = JSON.parse(String(params.payload)) as WaEvent;
            chain = chain.then(() => opts.onEvent(e)).catch((err) => opts.log(`whatsapp: ${err instanceof Error ? err.message : err}`));
          } else if (listening && method === "Runtime.executionContextCreated" && (params.context as { auxData?: { isDefault?: boolean } })?.auxData?.isDefault) {
            // The page reloaded: the listener is gone with it.
            chain = chain.then(() => install(c)).catch((err) => opts.log(`whatsapp: couldn't listen again after a reload: ${err instanceof Error ? err.message : err}`));
          }
        });
        cdp = c;
        await c.send("Runtime.enable");
        await c.send("Runtime.addBinding", { name: BINDING });
        await install(c);
        listening = true;
        await c.closed;
        if (!stopped) opts.log("whatsapp: the connection to WhatsApp Web closed; reconnecting");
      } catch (e) {
        opts.log(`whatsapp: ${e instanceof Error ? e.message : String(e)}`);
      }
      cdp = null;
      if (!stopped) await pause(10_000);
    }
  };
  const done = run();

  return async () => {
    stopped = true;
    // Leave the page as it was.
    await cdp?.js("window.__jfWhatsApp && window.__jfWhatsApp.stop()").catch(() => {});
    cdp?.close();
    wake();
    await done;
  };
}
