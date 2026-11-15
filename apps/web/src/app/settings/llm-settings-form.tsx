"use client";

import type { BackendConfig, LlmConfig, LlmTask, Preset } from "@jf/core/llm";
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Plug, Save, Trash2, X, XCircle } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { move, TextField } from "@/components/profile-editor/fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { saveLlmConfig, testBackend, type TestResult } from "@/server/settings-actions";

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

const KIND_LABEL: Record<BackendConfig["kind"], string> = {
  "claude-cli": "Claude Code CLI (subscription)",
  anthropic: "Anthropic API",
  "openai-compatible": "OpenAI-compatible API",
};

export function LlmSettingsForm({
  initial,
  isDefault,
  setKeys,
  presets,
  tasks,
}: {
  initial: LlmConfig;
  isDefault: boolean;
  setKeys: string[];
  presets: Preset[];
  tasks: Record<LlmTask, { label: string; hint: string }>;
}) {
  const [config, setConfig] = useState(initial);
  const [dirty, setDirty] = useState(isDefault);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const [saving, startSaving] = useTransition();

  const update = (fn: (c: LlmConfig) => void) => {
    setConfig((prev) => {
      const next = structuredClone(prev);
      fn(next);
      return next;
    });
    setDirty(true);
  };

  const addPreset = (name: string) => {
    const preset = presets.find((p) => p.name === name);
    if (!preset) return;
    update((c) => {
      let id = preset.backend.id;
      for (let n = 2; c.backends.some((b) => b.id === id); n++) id = `${preset.backend.id}-${n}`;
      c.backends.push({ ...preset.backend, id });
    });
  };

  const removeBackend = (id: string) =>
    update((c) => {
      c.backends = c.backends.filter((b) => b.id !== id);
      for (const task of Object.keys(c.routes) as LlmTask[]) c.routes[task] = c.routes[task].filter((x) => x !== id);
    });

  const runTest = async (b: BackendConfig) => {
    setTests((t) => ({ ...t, [b.id]: "running" }));
    const result = await testBackend(b);
    setTests((t) => ({ ...t, [b.id]: result }));
  };

  const save = () =>
    startSaving(async () => {
      const res = await saveLlmConfig(config);
      if (res.ok) {
        setDirty(false);
        toast.success("AI settings saved");
      } else {
        toast.error(res.error);
      }
    });

  const noteFor = (b: BackendConfig) =>
    presets.find((p) => p.backend.kind === b.kind && (b.kind !== "openai-compatible" || p.backend.id === b.id.replace(/-\d+$/, "")));

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle>AI providers</CardTitle>
            <CardDescription>
              {isDefault
                ? "Not saved yet: this is the default setup, based on which API keys are set (Settings → Keys)."
                : "API keys are set in Settings → Keys. Only the variable name is stored here."}
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <select className={selectClass} value="" onChange={(e) => addPreset(e.target.value)} aria-label="Add provider">
              <option value="">Add provider…</option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            <Button onClick={save} disabled={saving || !dirty}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          {config.backends.map((b, i) => {
            const preset = noteFor(b);
            const keyEnv = b.kind === "claude-cli" ? null : b.apiKeyEnv;
            const test = tests[b.id];
            return (
              <div key={i} className="grid gap-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{b.label}</span>
                    <Badge variant="outline">{KIND_LABEL[b.kind]}</Badge>
                    {keyEnv &&
                      (setKeys.includes(keyEnv) ? (
                        <Badge variant="secondary">{keyEnv} set</Badge>
                      ) : (
                        <Badge variant="destructive">{keyEnv} missing</Badge>
                      ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button variant="outline" size="sm" onClick={() => runTest(b)} disabled={test === "running"}>
                      {test === "running" ? <Loader2 className="animate-spin" /> : <Plug />} Test
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={() => removeBackend(b.id)} aria-label={`Remove ${b.label}`}>
                      <Trash2 className="text-destructive" />
                    </Button>
                  </div>
                </div>

                {test && test !== "running" && (
                  <p className={`flex items-start gap-1.5 text-sm ${test.ok ? "text-success" : "text-destructive"}`}>
                    {test.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}
                    <span className="break-words whitespace-pre-wrap">
                      {test.ok ? `Works: ${test.model} answered in ${(test.latencyMs / 1000).toFixed(1)}s` : test.error}
                    </span>
                  </p>
                )}

                <div className="grid gap-3 sm:grid-cols-3">
                  <TextField label="Name" value={b.label} onChange={(v) => update((c) => void (c.backends[i]!.label = v))} />
                  <TextField
                    label="Model"
                    hint={b.kind === "claude-cli" ? "sonnet, opus, haiku, or a full model id" : undefined}
                    value={b.model}
                    onChange={(v) => update((c) => void (c.backends[i]!.model = v))}
                  />
                  <TextField label="Id" hint="Used in routing and the usage log" value={b.id} disabled onChange={() => {}} />
                  {b.kind === "openai-compatible" && (
                    <>
                      <TextField
                        label="Base URL"
                        value={b.baseURL}
                        onChange={(v) =>
                          update((c) => {
                            const x = c.backends[i];
                            if (x?.kind === "openai-compatible") x.baseURL = v || undefined;
                          })
                        }
                      />
                      <TextField
                        label="API key variable"
                        value={b.apiKeyEnv}
                        onChange={(v) =>
                          update((c) => {
                            const x = c.backends[i];
                            if (x?.kind === "openai-compatible") x.apiKeyEnv = v || undefined;
                          })
                        }
                      />
                      <div className="grid gap-1.5">
                        <Label htmlFor={`json-${b.id}`}>JSON output</Label>
                        <select
                          id={`json-${b.id}`}
                          className={selectClass}
                          value={b.jsonMode}
                          onChange={(e) =>
                            update((c) => {
                              const x = c.backends[i];
                              if (x?.kind === "openai-compatible") x.jsonMode = e.target.value as typeof x.jsonMode;
                            })
                          }
                        >
                          <option value="json_schema">Strict schema</option>
                          <option value="json_object">Plain JSON (for models without schema support)</option>
                        </select>
                      </div>
                    </>
                  )}
                </div>
                {preset && (
                  <p className="text-xs text-muted-foreground">
                    {preset.note} <span className="text-foreground/70">Setup: {preset.setup}</span>
                  </p>
                )}
              </div>
            );
          })}
          {config.backends.length === 0 && <p className="text-sm text-muted-foreground">No providers. Add one above.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Which provider does what</CardTitle>
          <CardDescription>Left to right: the first one is tried first; the next takes over if it fails or hits its limit.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          {(Object.keys(tasks) as LlmTask[]).map((task) => {
            const route = config.routes[task];
            const unused = config.backends.filter((b) => !route.includes(b.id));
            const label = (id: string) => config.backends.find((b) => b.id === id)?.label ?? id;
            return (
              <div key={task} className="grid gap-2">
                <div>
                  <p className="text-sm font-medium">{tasks[task].label}</p>
                  <p className="text-xs text-muted-foreground">{tasks[task].hint}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {route.map((id, i) => (
                    <span key={id} className="flex items-center gap-0.5 rounded-lg border bg-muted/40 py-0.5 pr-0.5 pl-2.5 text-sm">
                      <span className="mr-1 text-muted-foreground tabular-nums">{i + 1}.</span>
                      {label(id)}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={i === 0}
                        onClick={() => update((c) => move(c.routes[task], i, i - 1))}
                        aria-label={`Try ${label(id)} earlier`}
                      >
                        <ArrowLeft />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={i === route.length - 1}
                        onClick={() => update((c) => move(c.routes[task], i, i + 1))}
                        aria-label={`Try ${label(id)} later`}
                      >
                        <ArrowRight />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => update((c) => void c.routes[task].splice(i, 1))}
                        aria-label={`Stop using ${label(id)} for this`}
                      >
                        <X />
                      </Button>
                    </span>
                  ))}
                  {unused.length > 0 && (
                    <select
                      className={`${selectClass} w-auto`}
                      value=""
                      aria-label={`Add a provider to ${tasks[task].label}`}
                      onChange={(e) => e.target.value && update((c) => void c.routes[task].push(e.target.value))}
                    >
                      <option value="">+ add</option>
                      {unused.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {route.length === 0 && <span className="text-sm text-destructive">Needs at least one provider</span>}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
