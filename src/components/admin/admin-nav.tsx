import Link from "next/link";
import { BRAND } from "@/lib/brand";

/** The two questions this page answers, kept apart: is it working, and is it selling. */
const TABS = [
  { href: "/admin", label: "Operations" },
  { href: "/admin/sales", label: "Sales" },
] as const;

export function AdminNav({ current }: { current: "/admin" | "/admin/sales" }) {
  return (
    <header className="mb-8">
      <h1 className="text-xl font-semibold tracking-tight">Admin</h1>
      <p className="text-muted-foreground text-sm">{BRAND.name} operations</p>
      <nav className="border-border mt-4 flex gap-1 border-b" aria-label="Admin sections">
        {TABS.map((tab) => {
          const active = tab.href === current;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors duration-150 ${
                active
                  ? "border-primary text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground border-transparent"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
