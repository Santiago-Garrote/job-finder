import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./client.ts";
import { secretStatus, setSecret, syncSecrets } from "./secrets.ts";

/** Just enough of drizzle for the one "secrets" setting row. */
function fakeDb() {
  const rows = new Map<string, unknown>();
  const db = {
    select: () => ({ from: () => ({ where: async () => (rows.has("secrets") ? [{ key: "secrets", value: rows.get("secrets") }] : []) }) }),
    insert: () => ({ values: (v: { key: string; value: unknown }) => ({ onConflictDoUpdate: async () => void rows.set(v.key, structuredClone(v.value)) }) }),
  };
  return { db: db as unknown as Db, rows };
}

const key = () => randomBytes(32).toString("base64");

describe("secrets", () => {
  beforeEach(() => {
    process.env.MASTER_KEY = key();
    delete process.env.MASTER_KEY_FILE;
    process.env.FREELANCER_TOKEN = "from-env-token";
    delete process.env.GMAIL_USER;
  });

  it("stores only ciphertext, wins over .env, and clearing brings .env back", async () => {
    const { db, rows } = fakeDb();
    await syncSecrets(db);
    await setSecret(db, "FREELANCER_TOKEN", "app-token-1234");
    expect(JSON.stringify(rows.get("secrets"))).not.toContain("app-token");

    expect(await syncSecrets(db)).toEqual(["FREELANCER_TOKEN"]);
    expect(process.env.FREELANCER_TOKEN).toBe("app-token-1234");
    expect(await syncSecrets(db)).toEqual([]);

    const status = (await secretStatus(db)).find((s) => s.name === "FREELANCER_TOKEN")!;
    expect(status).toMatchObject({ source: "app", shown: "1234" });

    await setSecret(db, "FREELANCER_TOKEN", null);
    await syncSecrets(db);
    expect(process.env.FREELANCER_TOKEN).toBe("from-env-token");
  });

  it("can't read one saved under another master key", async () => {
    const { db } = fakeDb();
    await setSecret(db, "GMAIL_USER", "me@example.com");
    process.env.MASTER_KEY = key();
    const status = (await secretStatus(db)).find((s) => s.name === "GMAIL_USER")!;
    expect(status.source).toBe("broken");
    expect(status.shown).toBeNull();
  });

  it("refuses to save without a master key", async () => {
    const { db } = fakeDb();
    delete process.env.MASTER_KEY;
    await expect(setSecret(db, "FREELANCER_TOKEN", "x")).rejects.toThrow(/master key/);
  });
});
