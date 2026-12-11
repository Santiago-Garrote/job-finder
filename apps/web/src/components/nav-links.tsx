"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isActive, LINKS, linkClass } from "./nav-config";

export function NavLinks() {
  const pathname = usePathname();
  return LINKS.map((l) => (
    <Link
      key={l.href}
      href={l.href}
      className={linkClass(isActive(l, pathname))}
    >
      {l.label}
    </Link>
  ));
}
