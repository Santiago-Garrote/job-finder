import { cn } from "@/lib/utils";

// Plain module: shared by the server-rendered nav fallback and the client NavLinks.
export const LINKS: { href: string; label: string; /** Other sections it covers, for the highlight. */ also?: string[] }[] = [
  { href: "/", label: "Dashboard" },
  { href: "/today", label: "Today" },
  { href: "/profile", label: "Profile" },
  // The whole job search: its hunts, each with its tabs inside (see app/hunts/[id]), like campaigns.
  { href: "/hunts", label: "Hunts", also: ["/applications", "/jobs", "/searches", "/automation", "/tailor", "/cv"] },
  { href: "/campaigns", label: "Campaigns" },
  { href: "/activity", label: "Activity" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/settings", label: "Settings" },
];

/** Whether a nav link is the section this page is in. */
export const isActive = (l: (typeof LINKS)[number], pathname: string) =>
  l.href === "/" ? pathname === "/" : [l.href, ...(l.also ?? [])].some((p) => pathname.startsWith(p));

export const linkClass = (active: boolean) =>
  cn(
    "shrink-0 rounded-md px-3 py-1.5 whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
    active && "bg-muted text-foreground",
  );
