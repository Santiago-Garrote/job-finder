/**
 * A phone in the terminal, to try the whole loop without the app:
 *
 *   pnpm phone:client <phone url> <pairing code>   pair (Settings → Phone), then connect
 *   pnpm phone:client <phone url> --token <token>  connect as an already paired one
 *
 * <phone url> is PHONE_URL, e.g. http://localhost:3100/phone. It prints every frame and
 * the notes it holds; type `2.1` to press note 2's first button, `2.3 some text` to send
 * a reply box, `list` to see the notes again, `quit` to leave.
 */
import { createInterface } from "node:readline";
import { hostname } from "node:os";
import { WebSocket } from "ws";
import { PROTOCOL_VERSION, type Note, type ServerFrame } from "./protocol.ts";

const [url, codeOrFlag, maybeToken] = process.argv.slice(2);
if (!url || !codeOrFlag) {
  console.error("usage: pnpm phone:client <phone url> <pairing code>  |  <phone url> --token <token>");
  process.exit(1);
}
const base = url.replace(/\/$/, "");

async function pair(code: string): Promise<string> {
  const res = await fetch(`${base}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, device: `dev client (${hostname()})` }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) throw new Error(body.error ?? `pairing failed: HTTP ${res.status}`);
  console.log(`paired; to connect again: pnpm phone:client ${base} --token ${body.token}`);
  return body.token;
}

const notes = new Map<string, Note>();

function printNotes() {
  if (!notes.size) return console.log("  (no notes)");
  [...notes.values()].forEach((n, i) => {
    console.log(`  ${i + 1}. [${n.channel}] ${n.title}\n     ${n.body}${n.status ? `\n     → ${n.status}` : ""}`);
    n.actions.forEach((a, j) => {
      const kind = a.input ? ` (reply box${a.input.choices?.length ? `: ${a.input.choices.join(" / ")}` : ""})` : a.open ? ` (opens ${a.open === "bubble" ? "bubble" : a.open.url})` : "";
      console.log(`     ${i + 1}.${j + 1} ${a.label}${kind}`);
    });
  });
}

const token = codeOrFlag === "--token" ? maybeToken : await pair(codeOrFlag);
if (!token) throw new Error("--token needs a token");

const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws`, { headers: { authorization: `Bearer ${token}` } });
let refs = 0;

ws.on("unexpected-response", (_req, res) => {
  console.error(`refused: HTTP ${res.statusCode}`);
  process.exit(1);
});
ws.on("open", () => {
  console.log("connected");
  ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, device: "dev client", app: "terminal" }));
});
ws.on("close", (code, reason) => {
  console.log(`closed (${code}${reason.length ? ` ${reason}` : ""})`);
  process.exit(0);
});
ws.on("message", (data) => {
  const f = JSON.parse(data.toString()) as ServerFrame;
  console.log(`← ${JSON.stringify(f)}`);
  switch (f.t) {
    case "ping":
      return ws.send(JSON.stringify({ t: "pong" }));
    case "sync":
      notes.clear();
      for (const n of f.notes) notes.set(n.id, n);
      return printNotes();
    case "show":
      notes.set(f.note.id, f.note);
      return printNotes();
    case "remove":
      notes.delete(f.id);
      return printNotes();
  }
});

createInterface({ input: process.stdin }).on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  if (text === "quit") return ws.close();
  if (text === "list") return printNotes();
  const m = text.match(/^(\d+)\.(\d+)(?:\s+(.*))?$/);
  const note = m ? [...notes.values()][Number(m[1]) - 1] : undefined;
  const action = note?.actions[Number(m![2]) - 1];
  if (!action) return console.log("type <note>.<button> [text], list, or quit");
  if (!action.send) return console.log(`that one opens ${action.open === "bubble" ? "the bubble" : (action.open?.url ?? "nothing")}`);
  const frame = { t: "act", ref: `r${++refs}`, send: action.send, ...(m![3] ? { value: m![3] } : {}) };
  console.log(`→ ${JSON.stringify(frame)}`);
  ws.send(JSON.stringify(frame));
});
