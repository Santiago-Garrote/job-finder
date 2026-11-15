import { cn } from "@/lib/utils";

// Plain module: shared by the server-rendered nav fallback and the client NavLinks.
export const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/profile", label: "Profile" },
  { href: "/jobs", label: "Jobs" },
  { href: "/searches", label: "Searches" },
  { href: "/applications", label: "Applications" },
  { href: "/activity", label: "Activity" },
  { href: "/automation", label: "Automation" },
  { href: "/tailor", label: "Tailor CV" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/settings", label: "Settings" },
] as const;

export const linkClass = (active: boolean) =>
  cn(
    "shrink-0 rounded-md px-3 py-1.5 whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
    active && "bg-muted text-foreground",
  );
