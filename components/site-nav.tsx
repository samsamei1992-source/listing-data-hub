"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Desk" },
  { href: "/overview", label: "Overview" },
  { href: "/announcements", label: "Announcements" },
  { href: "/logos", label: "Logos" },
];

export function SiteNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-4 text-sm" aria-label="Sections">
      {LINKS.map((item) => {
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}
            aria-current={active ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
