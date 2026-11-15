/** Once, when the server starts: keys saved in Settings → Keys into process.env, before any request reads one. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { createDb, syncSecrets } = await import("@jf/db");
  // The same pool as server/db.ts (which is "server-only", so not importable here).
  const g = globalThis as unknown as { jfDb?: ReturnType<typeof createDb> };
  const db = (g.jfDb ??= createDb());
  await syncSecrets(db).catch((e) => console.error("keys: couldn't read the saved keys:", e));
}
