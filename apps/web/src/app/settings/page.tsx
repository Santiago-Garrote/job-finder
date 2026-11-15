import { LLM_STEPS, PRESETS, TASK_INFO, type LlmStep } from "@jf/core/llm";
import { parseChannels } from "@jf/notify";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { loadGithubStatus } from "@/server/github";
import { phoneUrl } from "@/server/phone";
import { loadApplyState, loadLlmSettings, loadLlmUsage, loadLlmUsageBySteps, loadMailStatus, loadPhones, loadSecrets } from "@/server/queries";
import { BiddingSettingsForm, LinkedInSettingsForm, SitesSettingsForm } from "./apply-settings-form";
import { GithubConnect } from "./github-connect";
import { KeysForm } from "./keys-form";
import { LlmSettingsForm } from "./llm-settings-form";
import { NotifyTest } from "./notify-test";
import { PhoneList, PhonePairing } from "./phone-settings";

export const metadata: Metadata = { title: "Settings" };

/** The sidebar's sections, in groups; the first is shown when none is asked for (?section=). */
const GROUPS = [
  {
    label: "Applying",
    sections: [
      { id: "applying", label: "Applying and LinkedIn", render: () => <ApplySection part="linkedin" /> },
      { id: "sites", label: "Company sites and email", render: () => <ApplySection part="sites" /> },
      { id: "bids", label: "Freelancer bids", render: () => <ApplySection part="bids" /> },
    ],
  },
  {
    label: "Connections",
    sections: [
      { id: "inbox", label: "Inbox", render: () => <MailSection /> },
      { id: "notifications", label: "Notifications", render: () => <NotifySection /> },
      { id: "phone", label: "Phone", render: () => <PhoneSection /> },
      { id: "github", label: "GitHub", render: () => <GithubSection /> },
      { id: "keys", label: "Keys", render: () => <KeysSection /> },
    ],
  },
  {
    label: "AI",
    sections: [
      { id: "ai", label: "Providers", render: () => <LlmSection /> },
      { id: "usage", label: "Usage", render: () => <UsageSection /> },
    ],
  },
] satisfies { label: string; sections: { id: string; label: string; render: () => ReactNode }[] }[];

const SECTIONS = GROUPS.flatMap((g) => g.sections);

export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <>
      <PageHeader
        title="Settings"
        description="How applications are sent, where you're told about them, and which AI providers job-finder uses for each task."
      />
      {/* The section comes from the URL, which only exists at request time. */}
      <Suspense
        fallback={
          <SettingsLayout active={null}>
            <Loading />
          </SettingsLayout>
        }
      >
        <ChosenSection searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function ChosenSection({ searchParams }: { searchParams: PageProps<"/settings">["searchParams"] }) {
  const { section: raw } = await searchParams;
  const section = SECTIONS.find((s) => s.id === raw) ?? SECTIONS[0]!;
  return (
    <SettingsLayout active={section.id}>
      <Suspense key={section.id} fallback={<Loading />}>
        {section.render()}
      </Suspense>
    </SettingsLayout>
  );
}

/** Sidebar on the left (a row of links above the section on a phone), the section beside it. */
function SettingsLayout({ active, children }: { active: string | null; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8">
      <nav aria-label="Settings sections" className="md:sticky md:top-6 md:self-start">
        {/* On a phone the groups scroll sideways instead of stacking above the section. */}
        <div className="-mx-4 flex gap-4 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:grid md:gap-5 md:overflow-visible md:px-0">
          {GROUPS.map((g) => (
            <div key={g.label} className="grid shrink-0 content-start gap-1">
              <span className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.label}</span>
              <div className="flex gap-1 md:grid">
                {g.sections.map((s) => (
                  <Link
                    key={s.id}
                    href={`/settings?section=${s.id}`}
                    aria-current={s.id === active ? "page" : undefined}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                      s.id === active && "bg-muted font-medium text-foreground",
                    )}
                  >
                    {s.label}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Where you're told when an application needs you or a company replies (NOTIFY in .env). */
async function NotifySection() {
  await connection();
  const { channels, unknown } = parseChannels(process.env.NOTIFY);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>
          You&apos;re told when an application needs you (a captcha, a sign-in, a question, a form to finish), when a company
          replies with an interview, assessment, offer or rejection, and when something stops all applying; plus a short
          summary of the day every evening, at {process.env.SUMMARY_AT ?? "20:00"} (
          <code className="font-mono text-xs">SUMMARY_AT</code>, or <code className="font-mono text-xs">off</code>). Each
          channel is one entry in <code className="font-mono text-xs">NOTIFY</code> in .env; the worker reads it when it starts.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {channels.length ? (
          <p>
            Sending to: <span className="font-medium">{channels.map((c) => c.name).join(", ")}</span>
          </p>
        ) : (
          <p className="text-muted-foreground">
            Only the{" "}
            <Link href="/settings?section=phone" className="text-primary underline-offset-4 hover:underline">
              phone app
            </Link>
            . Add a channel here only if you want to be told somewhere else too.
          </p>
        )}
        {unknown.length > 0 && <p className="text-warning">Not recognised: {unknown.join(", ")}</p>}
        <div className="grid gap-1 text-muted-foreground">
          <p>Channels you can add, space-separated:</p>
          <ul className="grid gap-0.5 font-mono text-xs">
            <li>telegram://BOT_TOKEN@CHAT_ID · a Telegram bot</li>
            <li>https://discord.com/api/webhooks/… · a Discord channel</li>
            <li>https://hooks.slack.com/services/… · a Slack channel</li>
            <li>webhook+https://your-server/hook · the notification as JSON, for anything else</li>
            <li>desktop:// · a notification on this computer</li>
            <li>log:// · the worker&apos;s output</li>
          </ul>
        </div>
        <NotifyTest />
      </CardContent>
    </Card>
  );
}

/** The Android companion: what needs you, answered from the notification (PLAN-phone.md). */
async function PhoneSection() {
  const phones = await loadPhones();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Phone</CardTitle>
        <CardDescription>
          The job-finder app keeps one connection to the worker and shows what needs you as notifications you act on in place:
          answer a question, say whether a submit went through. Each one goes away by itself once it&apos;s done, here or
          there. The worker serves it at <code className="font-mono text-xs">{phoneUrl()}</code> (
          <code className="font-mono text-xs">PHONE_URL</code>, port <code className="font-mono text-xs">PHONE_PORT</code>).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <PhoneList phones={phones} />
        <PhonePairing />
        <ol className="grid list-decimal gap-0.5 pl-5 text-muted-foreground">
          <li>
            Install the app: open{" "}
            <a className="font-mono text-xs text-foreground underline underline-offset-2" href={`${phoneUrl()}/app.apk`}>
              {phoneUrl()}/app.apk
            </a>{" "}
            on the phone (built with <code className="font-mono text-xs">pnpm phone:apk</code>; allow installing from the
            browser when asked).
          </li>
          <li>Pair a phone above and scan the code with the phone&apos;s camera.</li>
          <li>
            Allow notifications and &quot;no battery restrictions&quot; when the app asks. On a Samsung, also add it to
            Settings → Battery → Background usage limits → Never sleeping apps.
          </li>
          <li>Turn off the app&apos;s &quot;Connected&quot; notification channel; the connection keeps running.</li>
          <li>Set Tailscale as the phone&apos;s always-on VPN, so the worker is always reachable.</li>
        </ol>
      </CardContent>
    </Card>
  );
}

const code = (s: string) => <code className="font-mono text-xs">{s}</code>;

/** The GitHub account Profile → Add from GitHub reads (its repos, contributions, commits and pull requests). */
async function GithubSection() {
  const status = await loadGithubStatus();
  return (
    <Card id="github">
      <CardHeader>
        <CardTitle>GitHub</CardTitle>
        <CardDescription>
          Connected, Profile → Add from GitHub lists your repos, your organisations&apos; and the ones you&apos;ve contributed to,
          and writes each project from your own commits and pull requests, not just the README. Read-only: it never writes to
          GitHub.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {status.configured ? (
          <GithubConnect login={status.login} />
        ) : (
          <p className="text-warning">Not set up yet: follow the steps below, then restart the web app.</p>
        )}
        {status.expiresAt && (
          <p className="text-xs text-muted-foreground">
            This connection expires at {new Date(status.expiresAt).toLocaleString()}. To stop reconnecting, opt out of token
            expiry in the app (step 6) and connect again, or set {code("GITHUB_CLIENT_SECRET")}.
          </p>
        )}
        <details open={!status.configured}>
          <summary className="cursor-pointer font-medium">Setting up (once, about two minutes)</summary>
          <ol className="mt-2 grid list-decimal gap-1 pl-5 text-muted-foreground">
            <li>
              Open{" "}
              <a className="text-primary underline-offset-4 hover:underline" href="https://github.com/settings/apps/new" target="_blank" rel="noreferrer">
                github.com/settings/apps/new
              </a>
              . Name it anything (&quot;job-finder-yourname&quot;); Homepage URL can be your GitHub profile. Leave Callback URL empty.
            </li>
            <li>Tick <span className="text-foreground">Enable Device Flow</span>. Under Webhook, untick Active.</li>
            <li>
              Repository permissions: <span className="text-foreground">Contents: Read-only</span> and{" "}
              <span className="text-foreground">Pull requests: Read-only</span> (Metadata is read-only by itself). Nothing else.
            </li>
            <li>Where can it be installed: Only on this account. Create it.</li>
            <li>
              Copy its <span className="text-foreground">Client ID</span> into {code("GITHUB_CLIENT_ID=")} in .env and restart the
              web app. No secret is needed.
            </li>
            <li>
              Optional features → opt out of <span className="text-foreground">User-to-server token expiration</span>, or you&apos;ll
              reconnect every 8 hours. (Or generate a client secret and set {code("GITHUB_CLIENT_SECRET")} to renew by itself.)
            </li>
            <li>
              Install App → install it on your account, on all repositories, so your private repos can be read. Public repos,
              yours or anyone&apos;s, are read without it. An organisation&apos;s private repos need it installed there by an owner.
            </li>
          </ol>
        </details>
      </CardContent>
    </Card>
  );
}

/** The inbox watcher that turns replies into application events. */
async function MailSection() {
  const { configured, user, sync, counts } = await loadMailStatus();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Replies from your inbox</CardTitle>
        <CardDescription>
          The worker keeps a read-only connection to Gmail and is told the moment an email arrives. Job emails are matched to
          your applications and added to their timelines; nothing is sent, deleted or marked as read.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-1 text-sm">
        {!configured ? (
          <p className="text-muted-foreground">
            Not set up: add your Gmail address and app password in{" "}
            <Link href="/settings?section=keys" className="underline">
              Keys
            </Link>
            .
          </p>
        ) : (
          <>
            <p>
              <span className="font-medium">{user}</span>{" "}
              <span className={sync?.connected ? "text-success" : "text-warning"}>
                · {sync?.connected ? "connected, waiting for new email" : "not connected (is the worker running?)"}
              </span>
            </p>
            <p className="text-muted-foreground">
              {sync ? `Last checked ${new Date(sync.lastSyncAt).toLocaleString()} · ` : ""}
              {counts.matched ?? 0} replies on applications · {counts.unmatched ?? 0} to sort · {counts.ignored ?? 0} job emails
              that changed nothing
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
async function ApplySection({ part }: { part: "linkedin" | "sites" | "bids" }) {
  const { settings, session, today, todaySites } = await loadApplyState();
  if (part === "sites") return <SitesSettingsForm initial={settings} today={todaySites} />;
  if (part === "bids") return <BiddingSettingsForm initial={settings} />;
  return <LinkedInSettingsForm initial={settings} session={session} today={today} />;
}

async function LlmSection() {
  const { config, isDefault, setKeys } = await loadLlmSettings();
  return <LlmSettingsForm initial={config} isDefault={isDefault} setKeys={setKeys} presets={PRESETS} tasks={TASK_INFO} />;
}

const usd = (n: number) => (n === 0 ? "—" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);

/** A step's name; calls from before steps were recorded show their task. */
function stepLabel(step: string) {
  if (step.startsWith("task:")) {
    const task = step.slice(5);
    return `${TASK_INFO[task as keyof typeof TASK_INFO]?.label ?? task} (before steps were recorded)`;
  }
  return LLM_STEPS[step as LlmStep] ?? step;
}

async function UsageSection() {
  const [rows, steps] = await Promise.all([loadLlmUsage(7), loadLlmUsageBySteps(7)]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>AI usage, last 7 days</CardTitle>
        <CardDescription>
          Every attempt, including fallbacks. “Equivalent” is what subscription calls would have cost at API prices, not money
          spent.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {steps.length > 0 && (
          <>
            <h3 className="mb-2 text-sm font-medium">By step</h3>
            <Table className="mb-6">
              <TableHeader>
                <TableRow>
                  <TableHead>Step</TableHead>
                  <TableHead className="text-right">Today</TableHead>
                  <TableHead className="text-right">7 days</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Avg time</TableHead>
                  <TableHead className="text-right">Tokens</TableHead>
                  <TableHead className="text-right">Spent</TableHead>
                  <TableHead className="text-right">Equivalent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {steps.map((r) => (
                  <TableRow key={r.step}>
                    <TableCell className="whitespace-normal">
                      <span className="font-medium">{stepLabel(r.step)}</span>
                      {r.models?.length ? <span className="block text-xs text-muted-foreground">{r.models.join(", ")}</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.today}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.calls}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.failures}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.avgLatencyMs ? `${(r.avgLatencyMs / 1000).toFixed(1)}s` : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.tokens.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{usd(r.costUsd)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{usd(r.nominalUsd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <h3 className="mb-2 text-sm font-medium">By provider</h3>
          </>
        )}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No calls yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Provider</TableHead>
                <TableHead className="text-right">Today</TableHead>
                <TableHead className="text-right">7 days</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Avg time</TableHead>
                <TableHead className="text-right">Tokens</TableHead>
                <TableHead className="text-right">Spent</TableHead>
                <TableHead className="text-right">Equivalent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={`${r.backend}/${r.model}`}>
                  <TableCell>
                    <span className="font-medium">{r.backend}</span>
                    <span className="text-muted-foreground"> · {r.model}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.today}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.calls}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.failures}
                    {r.rateLimited > 0 && <span className="text-warning"> ({r.rateLimited} limit)</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.avgLatencyMs ? `${(r.avgLatencyMs / 1000).toFixed(1)}s` : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.tokens.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{usd(r.costUsd)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{usd(r.nominalUsd)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** Secrets: pasted here, stored encrypted under the server's master key; the server's environment is the fallback. */
async function KeysSection() {
  const { secrets, canSave } = await loadSecrets();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Keys</CardTitle>
        <CardDescription>
          Tokens and passwords job-finder uses. One saved here is encrypted with the server&apos;s master key before it&apos;s
          stored, is never shown again (only its last characters), wins over the server&apos;s environment, and is in use
          right away, no restart.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!canSave && (
          <p className="text-sm text-warning">
            No master key, so keys can&apos;t be saved here: set <code className="font-mono text-xs">MASTER_KEY_FILE</code> (a file
            with 32 random bytes, base64: <code className="font-mono text-xs">openssl rand -base64 32</code>) or{" "}
            <code className="font-mono text-xs">MASTER_KEY</code> and restart. Until then they come from .env.
          </p>
        )}
        <KeysForm secrets={secrets} canSave={canSave} />
      </CardContent>
    </Card>
  );
}
