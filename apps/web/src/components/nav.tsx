import { BriefcaseBusiness } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { LINKS, linkClass } from "./nav-config";
import { NavLinks } from "./nav-links";

export function Nav() {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold">
          <BriefcaseBusiness className="size-5 text-primary" />
          job-finder
        </Link>
        {/* On a phone the links scroll sideways inside the bar instead of widening the page. */}
        <nav className="-mr-4 flex min-w-0 gap-1 overflow-x-auto pr-4 text-sm [scrollbar-width:none] sm:mr-0 sm:pr-0">
          {/* The active-link highlight reads the URL, which only exists at request time. */}
          <Suspense
            fallback={LINKS.map((l) => (
              <Link key={l.href} href={l.href} className={linkClass(false)}>
                {l.label}
              </Link>
            ))}
          >
            <NavLinks />
          </Suspense>
        </nav>
      </div>
    </header>
  );
}
