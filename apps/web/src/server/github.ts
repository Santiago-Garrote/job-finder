import "server-only";
import { GithubAuthError, listGithubRepos, refreshGithubToken, type GithubDevice, type GithubRepoChoice, type GithubToken } from "@jf/core";
import { setting } from "@jf/db";
import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "./db";

/**
 * The connected GitHub account (Settings → GitHub): its token, kept in the database, and
 * the sign-in waiting for its code. GITHUB_CLIENT_ID is the GitHub App's (see .env.example);
 * GITHUB_CLIENT_SECRET only renews expiring tokens.
 */
export interface GithubAccount {
  login: string;
  connectedAt: string;
  token: GithubToken;
}

const ACCOUNT = "github";
const DEVICE = "github_device";

export const githubClientId = () => process.env.GITHUB_CLIENT_ID?.trim() || null;

async function read<T>(key: string): Promise<T | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, key));
  return (row?.value as T | undefined) ?? null;
}

export async function write(key: typeof ACCOUNT | typeof DEVICE, value: GithubAccount | GithubDevice | null) {
  if (value === null) return void (await db.delete(setting).where(eq(setting.key, key)));
  await db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

export const readDevice = () => read<GithubDevice>(DEVICE);
export const readAccount = () => read<GithubAccount>(ACCOUNT);

/** The account's token, renewed when it's about to expire; null when none is connected. Throws GithubAuthError when it has to be connected again. */
export async function githubToken(): Promise<{ token: string; login: string } | null> {
  const account = await readAccount();
  if (!account) return null;
  const { token } = account;
  const soon = token.expiresAt && Date.parse(token.expiresAt) - Date.now() < 5 * 60_000;
  if (!soon) return { token: token.accessToken, login: account.login };
  const id = githubClientId();
  const secret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!id || !secret || !token.refreshToken || (token.refreshExpiresAt && Date.parse(token.refreshExpiresAt) < Date.now())) {
    throw new GithubAuthError("The GitHub connection expired: connect it again in Settings (or turn off token expiry in the GitHub App, see .env.example).");
  }
  const next = await refreshGithubToken(id, secret, token.refreshToken);
  await write(ACCOUNT, { ...account, token: next });
  return { token: next.accessToken, login: account.login };
}

/** For pages: who's connected, without the token. */
export async function loadGithubStatus(): Promise<{ configured: boolean; login: string | null; connectedAt: string | null; expiresAt: string | null }> {
  await connection();
  const account = await readAccount();
  return {
    configured: !!githubClientId(),
    login: account?.login ?? null,
    connectedAt: account?.connectedAt ?? null,
    expiresAt: account?.token.refreshToken && !process.env.GITHUB_CLIENT_SECRET ? account.token.expiresAt : null,
  };
}

/** The repos the connected account could add, or why there are none. */
export async function loadGithubRepos(): Promise<{ login: string; repos: GithubRepoChoice[] } | { error: string } | null> {
  await connection();
  try {
    const auth = await githubToken();
    if (!auth) return null;
    return await listGithubRepos({ token: auth.token });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
