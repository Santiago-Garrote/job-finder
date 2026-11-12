import { describe, expect, it } from "vitest";
import { handleAct, type PhoneOps } from "./actions.ts";
import { parsePhoneFrame, type ActFrame, type Note } from "./protocol.ts";

function fakeOps(over: Partial<PhoneOps> = {}) {
  const calls: string[] = [];
  const ops: PhoneOps = {
    answer: async (id, v) => (calls.push(`answer ${id} ${v}`), { requeued: 2 }),
    confirm: async (id) => (calls.push(`confirm ${id}`), true),
    retry: async (id) => void calls.push(`retry ${id}`),
    handoff: async (id) => (calls.push(`handoff ${id}`), true),
    submitted: async (id) => void calls.push(`submitted ${id}`),
    dismiss: async (id) => (calls.push(`dismiss ${id}`), true),
    reply: async (id, s) => (calls.push(`reply ${id} ${s}`), true),
    ...over,
  };
  return { ops, calls };
}

const note = (id: string, actions: Note["actions"] = [{ label: "Yes", send: {} }]): Note => ({ id, channel: "needs-you", title: "T", body: "B", actions });
const act = (send: Record<string, unknown>, value?: string): ActFrame => ({ t: "act", ref: "r1", send, ...(value === undefined ? {} : { value }) });

async function run(send: Record<string, unknown>, value?: string, over?: Partial<PhoneOps>, current?: Note) {
  const f = fakeOps(over);
  const out = await handleAct(act(send, value), { ops: f.ops, current: (id) => (current && current.id === id ? current : undefined) });
  return { ...out, calls: f.calls };
}

describe("phone actions", () => {
  it("answer: a button's value, or what was typed; then the note shows it saved, without buttons", async () => {
    const n = note("question:q1");
    const button = await run({ do: "answer", note: "question:q1", question: "q1", value: "Yes" }, undefined, {}, n);
    expect(button.calls).toEqual(["answer q1 Yes"]);
    expect(button.reply).toEqual([{ t: "result", ref: "r1", ok: true }]);
    expect(button.broadcast).toEqual([{ t: "show", note: { ...n, actions: [], status: "✅ Saved: Yes · 2 applications starting again" } }]);

    const typed = await run({ do: "answer", note: "question:q1", question: "q1" }, "  Maybe ", {}, n);
    expect(typed.calls).toEqual(["answer q1 Maybe"]);
  });

  it("answer: nothing typed, or the question already gone, is an error and changes nothing on the phone", async () => {
    const empty = await run({ do: "answer", note: "question:q1", question: "q1" }, "  ");
    expect(empty.calls).toEqual([]);
    expect(empty.reply).toEqual([{ t: "result", ref: "r1", ok: false, error: "Write an answer first." }]);
    const gone = await run({ do: "answer", note: "question:q1", question: "q1", value: "Yes" }, undefined, {
      answer: async () => {
        throw new Error("That question was already answered.");
      },
    });
    expect(gone.reply[0]).toMatchObject({ ok: false, error: "That question was already answered." });
    expect(gone.broadcast).toEqual([]);
  });

  it("confirm, retry, handoff, submitted reach the application", async () => {
    const n = note("confirm:a1");
    for (const [d, status] of [
      ["confirm", "✅ Marked sent"],
      ["retry", "🔁 Queued again; it runs within a minute"],
      ["handoff", "Opening on the computer…"],
      ["submitted", "✅ Marked sent"],
    ] as const) {
      const r = await run({ do: d, note: "confirm:a1", application: "a1" }, undefined, {}, n);
      expect(r.calls).toEqual([`${d} a1`]);
      expect(r.broadcast).toEqual([{ t: "show", note: { ...n, actions: [], status } }]);
    }
    const settled = await run({ do: "confirm", note: "confirm:a1", application: "a1" }, undefined, { confirm: async () => false });
    expect(settled.reply[0]).toMatchObject({ ok: false, error: "It was already settled." });
  });

  it("dismiss removes the note from every phone", async () => {
    const r = await run({ do: "dismiss", note: "news:n1", news: "n1" });
    expect(r.calls).toEqual(["dismiss n1"]);
    expect(r.broadcast).toEqual([{ t: "remove", id: "news:n1" }]);
  });

  it("test: the reply is echoed in the note, which keeps its Got it", async () => {
    const n = note("test:t1", [
      { label: "Got it", send: { do: "dismiss" } },
      { label: "Reply…", input: { placeholder: "Say something" }, send: { do: "test" } },
    ]);
    const r = await run({ do: "test", note: "test:t1", news: "t1" }, "hello", {}, n);
    expect(r.calls).toEqual(["reply t1 You said: hello"]);
    expect(r.broadcast).toEqual([{ t: "show", note: { ...n, status: "You said: hello", actions: [n.actions[0]] } }]);
  });

  it("an unknown or malformed action is refused", async () => {
    expect((await run({ do: "launch" })).reply[0]).toMatchObject({ t: "result", ok: false });
    expect((await run({ do: "confirm", note: "x" })).calls).toEqual([]);
  });
});

describe("frames from the phone", () => {
  it("reads hello, act and pong", () => {
    expect(parsePhoneFrame('{"t":"hello","v":1,"device":"Pixel 8","app":"1.0"}')).toEqual({ t: "hello", v: 1, device: "Pixel 8", app: "1.0" });
    expect(parsePhoneFrame('{"t":"act","ref":"r1","send":{"do":"answer"},"value":"Yes"}')).toMatchObject({ t: "act", value: "Yes" });
    expect(parsePhoneFrame('{"t":"pong"}')).toEqual({ t: "pong" });
  });

  it("refuses anything else", () => {
    for (const raw of ["not json", "[]", '{"t":"show"}', '{"t":"act","send":{}}', '{"t":"act","ref":"r","send":"x"}', '{"t":"hello"}']) {
      expect(parsePhoneFrame(raw)).toBeNull();
    }
  });
});
