import { PRESETS, TASK_INFO } from "@jf/core/llm";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { loadApplyState, loadLlmSettings, loadLlmUsage } from "@/server/queries";
import { ApplySettingsForm } from "./apply-settings-form";
import { LlmSettingsForm } from "./llm-settings-form";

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
          <LlmSection />
        </Suspense>
        <Suspense fallback={<Loading label="Loading usage…" />}>
          <UsageSection />
        </Suspense>
      </div>
    </>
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
