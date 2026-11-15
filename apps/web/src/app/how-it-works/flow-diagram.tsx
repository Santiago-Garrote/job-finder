"use client";

import Link from "next/link";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** Who acts at a step: the system, you, or nobody (an end). */
export type Tone = "system" | "you" | "good" | "bad" | "muted";

export interface FlowNode {
  id: string;
  /** Top-left corner and width on the diagram's 1140-wide grid; every node is NODE_H tall. */
  x: number;
  y: number;
  w: number;
  title: string;
  sub: string;
  tone: Tone;
  /** Live: how many are at this step now (null: nothing to count). */
  count?: number | null;
  countLabel?: string;
  /** Where they go next without an arrow: back to the queue, on to sent. */
  next?: string;
  href?: string;
  /** The annotation: what happens here and what moves it on. */
  note: string;
  /** Settings that gate this step. */
  gates?: string;
}

export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  /** Leaves from the side instead of the bottom (nodes on the same row). */
  side?: boolean;
}

export interface FlowPhase {
  label: string;
  y: number;
}

const W = 1140;
const NODE_H = 86;

const TONE: Record<Tone, string> = {
  system: "border-border bg-card",
  you: "border-warning/70 bg-warning/10",
  good: "border-success/70 bg-success/10",
  bad: "border-destructive/50 bg-destructive/5",
  muted: "border-dashed border-border bg-muted/40 text-muted-foreground",
};

/** The flow as a diagram: phases down the left, steps as boxes, arrows between them; click a step for its note. */
export function FlowDiagram({ phases, nodes, edges }: { phases: FlowPhase[]; nodes: FlowNode[]; edges: FlowEdge[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const height = Math.max(...nodes.map((n) => n.y)) + NODE_H + 24;
  const number = new Map(nodes.map((n, i) => [n.id, i + 1]));

  const pick = (id: string) => {
    setSelected(id);
    document.getElementById(`note-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="grid gap-8">
      <Legend />
      {/* Drawn at a fixed width; on a narrow screen it scrolls sideways and the notes below stay readable. */}
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div className="relative" style={{ width: W, height }}>
          <svg className="absolute inset-0 text-muted-foreground" width={W} height={height} aria-hidden>
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
              </marker>
            </defs>
            {phases.map((p, i) => (
              <line key={p.label} x1={0} x2={W} y1={p.y - 18} y2={p.y - 18} stroke="currentColor" strokeOpacity={i ? 0.15 : 0} strokeDasharray="2 6" />
            ))}
            {edges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (!a || !b) return null;
              const path = edgePath(a, b, e.side);
              const lit = selected && (e.from === selected || e.to === selected);
              return (
                <g key={`${e.from}-${e.to}`} className={cn("transition-opacity", selected && !lit && "opacity-30")}>
                  <path d={path.d} fill="none" stroke="currentColor" strokeWidth={lit ? 2 : 1.25} markerEnd="url(#arrow)" />
                  {e.label && (
                    <foreignObject x={path.mx - 80} y={path.my - 11} width={160} height={22}>
                      <div className="flex h-full items-center justify-center">
                        <span className="rounded bg-background px-1.5 text-[10.5px] leading-tight whitespace-nowrap text-muted-foreground">{e.label}</span>
                      </div>
                    </foreignObject>
                  )}
                </g>
              );
            })}
          </svg>

          {phases.map((p) => (
            <div key={p.label} className="absolute left-0 w-28 text-xs font-medium tracking-wide text-muted-foreground uppercase" style={{ top: p.y + 4 }}>
              {p.label}
            </div>
          ))}

          {nodes.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => pick(n.id)}
              className={cn(
                "absolute grid content-start gap-0.5 rounded-lg border px-2.5 py-2 text-left shadow-xs transition hover:ring-2 hover:ring-primary/30",
                TONE[n.tone],
                selected === n.id && "ring-2 ring-primary",
              )}
              style={{ left: n.x, top: n.y, width: n.w, height: NODE_H }}
            >
              <span className="flex items-start justify-between gap-1">
                <span className="text-[13px] leading-tight font-medium">
                  <span className="mr-1 text-muted-foreground tabular-nums">{number.get(n.id)}</span>
                  {n.title}
                </span>
                {n.count != null && (
                  <span className="shrink-0 rounded-full bg-foreground/10 px-1.5 text-[11px] font-medium tabular-nums" title={n.countLabel}>
                    {n.count}
                  </span>
                )}
              </span>
              <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">{n.sub}</span>
              {n.next && <span className="truncate text-[10.5px] font-medium text-primary">{n.next}</span>}
            </button>
          ))}
        </div>
      </div>

      <ol className="grid gap-3 md:grid-cols-2">
        {nodes.map((n) => (
          <li
            key={n.id}
            id={`note-${n.id}`}
            className={cn("grid gap-1 rounded-lg border p-3 text-sm transition-colors", selected === n.id ? "border-primary bg-primary/5" : "bg-card")}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-medium">
                <span className="mr-1.5 text-muted-foreground tabular-nums">{number.get(n.id)}</span>
                {n.title}
              </span>
              {n.count != null && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {n.count} {n.count === 1 ? (n.countLabel ?? "").replace(/(?<!e)s\b/, "") : (n.countLabel ?? "")}
                </span>
              )}
            </span>
            <span className="text-muted-foreground">{n.note}</span>
            {n.next && <span className="text-xs font-medium text-primary">{n.next}</span>}
            {n.gates && <span className="text-xs text-muted-foreground">Settings: {n.gates}</span>}
            {n.href && (
              <Link href={n.href} className="w-fit text-xs text-primary underline-offset-4 hover:underline">
                Open
              </Link>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Legend() {
  const item = (tone: Tone, label: string) => (
    <span className="flex items-center gap-1.5">
      <span className={cn("size-3 rounded-sm border", TONE[tone])} />
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
      {item("system", "job-finder does it")}
      {item("you", "your turn")}
      {item("good", "a good end")}
      {item("bad", "a closed end")}
      {item("muted", "set aside")}
      <span>Numbers in the corner: how many are there now. Click a step for its note.</span>
    </div>
  );
}

/** A curve from a's bottom to b's top (or side to side on one row), and its middle for the label. */
function edgePath(a: FlowNode, b: FlowNode, side?: boolean) {
  if (side || a.y === b.y) {
    const right = b.x > a.x;
    const sx = right ? a.x + a.w : a.x;
    const tx = right ? b.x : b.x + b.w;
    const sy = a.y + NODE_H / 2;
    const ty = b.y + NODE_H / 2;
    const dx = (tx - sx) / 2;
    return { d: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`, mx: (sx + tx) / 2, my: (sy + ty) / 2 };
  }
  const sx = a.x + a.w / 2;
  const sy = a.y + NODE_H;
  const tx = b.x + b.w / 2;
  const ty = b.y;
  const dy = (ty - sy) / 2;
  return { d: `M ${sx} ${sy} C ${sx} ${sy + dy}, ${tx} ${ty - dy}, ${tx} ${ty}`, mx: (sx + tx) / 2, my: (sy + ty) / 2 };
}
