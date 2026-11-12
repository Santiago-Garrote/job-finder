import { PRESETS, TASK_INFO } from "@jf/core/llm";
import { parseChannels } from "@jf/notify";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { phoneUrl } from "@/server/phone";
import { loadApplyState, loadLlmSettings, loadLlmUsage, loadMailStatus, loadPhones } from "@/server/queries";
import { ApplySettingsForm } from "./apply-settings-form";
import { LlmSettingsForm } from "./llm-settings-form";
import { NotifyTest } from "./notify-test";
import { PhoneList, PhonePairing } from "./phone-settings";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="How applications are sent, and which AI providers job-finder uses for each task."
      />
      <div className="grid gap-6">
        <Suspense fallback={<Loading />}>
          <ApplySection />
        </Suspense>
        <Suspense fallback={<Loading />}>
          <MailSection />
        </Suspense>
        <Suspense fallback={<Loading />}>
          <NotifySection />
        </Suspense>
        <Suspense fallback={<Loading />}>
          <PhoneSection />
        </Suspense>
        <Suspense fallback={<Loading />}>
          <LlmSection />
        </Suspense>
        <Suspense fallback={<Loading label="Loading usage…" />}>
          <UsageSection />
        </Suspense>
      </div>
    </>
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
          <p className="text-muted-foreground">No channels yet.</p>
        )}
        {unknown.length > 0 && <p className="text-warning">Not recognised: {unknown.join(", ")}</p>}
        <div className="grid gap-1 text-muted-foreground">
          <p>Channels you can add, space-separated:</p>
          <ul className="grid gap-0.5 font-mono text-xs">
            <li>ntfy://ntfy.sh/a-long-random-topic · push to your phone with the ntfy app, no account</li>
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
            Not set up: add <code className="font-mono text-xs">GMAIL_USER</code> and{" "}
            <code className="font-mono text-xs">GMAIL_APP_PASSWORD</code> to .env and restart the worker.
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
async function ApplySection() {
  const { settings, session, today } = await loadApplyState();
  return <ApplySettingsForm initial={settings} session={session} today={today} />;
}

async function LlmSection() {
  const { config, isDefault, setKeys } = await loadLlmSettings();
  return <LlmSettingsForm initial={config} isDefault={isDefault} setKeys={setKeys} presets={PRESETS} tasks={TASK_INFO} />;
}

const usd = (n: number) => (n === 0 ? "—" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);

async function UsageSection() {
  const rows = await loadLlmUsage(7);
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
