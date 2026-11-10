import { BriefcaseBusiness } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { LINKS, linkClass } from "./nav-config";
import { NavLinks } from "./nav-links";

export function Nav() {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <BriefcaseBusiness className="size-5 text-primary" />
          job-finder
        </Link>
        <nav className="flex gap-1 text-sm">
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
