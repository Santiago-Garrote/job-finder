"use server";

import { pollGithubDevice, startGithubDevice } from "@jf/core";
import { revalidatePath } from "next/cache";
import { githubClientId, readDevice, write } from "./github";

type Fail = { ok: false; error: string };

/** Start connecting: GitHub's code for you to type at github.com/login/device. */
export async function connectGithub(): Promise<{ ok: true; userCode: string; verificationUri: string; interval: number; expiresAt: string } | Fail> {
  const id = githubClientId();
  if (!id) return { ok: false, error: "Set GITHUB_CLIENT_ID in .env first (see Settings → GitHub)." };
  try {
    const device = await startGithubDevice(id);
    await write("github_device", device);
    const { userCode, verificationUri, interval, expiresAt } = device;
    return { ok: true, userCode, verificationUri, interval, expiresAt };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Whether you've typed the code yet; once you have, the account is connected. */
export async function checkGithubConnect(): Promise<{ ok: true; state: "pending" | "connected" | "expired" | "denied"; login?: string; interval?: number } | Fail> {
  const id = githubClientId();
  const device = await readDevice();
  if (!id || !device) return { ok: true, state: "expired" };
  try {
    const r = await pollGithubDevice(id, device.deviceCode);
    if (r.status === "pending") return { ok: true, state: "pending" };
    if (r.status === "slow_down") return { ok: true, state: "pending", interval: r.interval };
    await write("github_device", null);
    if (r.status !== "ok") return { ok: true, state: r.status };
    const me = await fetch("https://api.github.com/user", {
      headers: { authorization: `Bearer ${r.token.accessToken}`, accept: "application/vnd.github+json", "user-agent": "job-finder" },
    });
    if (!me.ok) return { ok: false, error: `GitHub connected, but reading the account failed (${me.status}).` };
    const { login } = (await me.json()) as { login: string };
    await write("github", { login, connectedAt: new Date().toISOString(), token: r.token });
    revalidatePath("/settings");
    revalidatePath("/profile/github");
    return { ok: true, state: "connected", login };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Forget the account here. (Revoke the app too at github.com/settings/apps/authorizations to cut it off on GitHub's side.) */
export async function disconnectGithub(): Promise<{ ok: true }> {
  await write("github", null);
  await write("github_device", null);
  revalidatePath("/settings");
  revalidatePath("/profile/github");
  return { ok: true };
}
