"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface RailItem {
  key: string;
  label: string;
  href: string;
  icon: ReactNode;
  count?: number;
  /** It needs you: the count stays visible, as a badge, while the rail is thin. */
  urgent?: boolean;
}

export interface RailGroup {
  label: string;
  items: RailItem[];
}

/**
 * The sections of a hunt or a campaign: a thin rail of icons pinned to the window's left
 * edge, under the top nav, that opens over the page on hover (or keyboard focus) and closes
 * when you move away. On a touch screen, where there's no hover, the menu button opens and
 * closes it. The page next to it takes the whole remaining width.
 */
export function SectionRail({ groups, active, children }: { groups: RailGroup[]; active: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // A tap on a section closes it again.
  useEffect(() => setOpen(false), [active]);

  return (
    // Clear of the rail (w-12), on top of the layout's own padding.
    <div className="pl-12 sm:pl-14">
      {/* Under the top nav (h-14 and its border), down to the bottom of the window. */}
      <div className="fixed top-[57px] bottom-0 left-0 z-30">
        <nav
          aria-label="Sections"
          className={cn(
            "group/rail h-full w-12 overflow-x-hidden overflow-y-auto border-r bg-card p-1.5 transition-[width,box-shadow] duration-150 hover:w-56 hover:shadow-2xl focus-within:w-56 focus-within:shadow-2xl",
            open && "w-56 shadow-2xl",
          )}
        >
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="mb-1 flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted [@media(hover:hover)]:hidden"
            aria-label={open ? "Close sections" : "Open sections"}
          >
            <Menu className="size-4" />
          </button>
          {groups.map((g, gi) => (
            <div key={g.label} className={cn(gi > 0 && "mt-1.5 border-t pt-1.5")}>
              <div
                className={cn(
                  "h-5 px-2 text-[10px] tracking-wider whitespace-nowrap text-muted-foreground uppercase opacity-0 transition-opacity group-hover/rail:opacity-100 group-focus-within/rail:opacity-100",
                  open && "opacity-100",
                )}
              >
                {g.label}
              </div>
              {g.items.map((it) => {
                const on = it.key === active;
                return (
                  <Link
                    key={it.key}
                    href={it.href}
                    title={it.label}
                    className={cn(
                      "relative flex h-9 items-center gap-3 rounded-md px-2.5 text-sm whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground",
                      on && "bg-muted text-foreground",
                    )}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">{it.icon}</span>
                    <span className={cn("opacity-0 transition-opacity group-hover/rail:opacity-100 group-focus-within/rail:opacity-100", open && "opacity-100")}>{it.label}</span>
                    {it.count !== undefined && (
                      <span
                        className={cn(
                          "ml-auto text-xs tabular-nums opacity-0 transition-opacity group-hover/rail:opacity-100 group-focus-within/rail:opacity-100",
                          it.urgent && it.count > 0 && "text-warning",
                          open && "opacity-100",
                        )}
                      >
                        {it.count}
                      </span>
                    )}
                    {/* Thin: what needs you keeps its count, as a badge on the icon. */}
                    {it.urgent && !!it.count && (
                      <span
                        className={cn(
                          "absolute top-0 right-0 min-w-4 rounded-full bg-warning px-1 text-center text-[9px] leading-4 font-semibold text-background transition-opacity group-hover/rail:opacity-0 group-focus-within/rail:opacity-0",
                          open && "opacity-0",
                        )}
                      >
                        {it.count > 99 ? "99+" : it.count}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </div>
      {children}
    </div>
  );
}
