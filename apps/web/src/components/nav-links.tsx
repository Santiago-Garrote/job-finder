"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LINKS, linkClass } from "./nav-config";

export function NavLinks() {
  const pathname = usePathname();
  return LINKS.map((l) => (
    <Link
      key={l.href}
      href={l.href}
      className={linkClass(l.href === "/" ? pathname === "/" : pathname.startsWith(l.href))}
    >
      {l.label}
    </Link>
  ));
}
