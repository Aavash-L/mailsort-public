"use client";

import { useSyncExternalStore } from "react";
import { ThemeProvider as NextThemes, useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Light by default, so the site looks as designed until someone asks for
 * otherwise. The choice is remembered per browser; "System" follows the
 * device.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemes
      attribute="class"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
      storageKey="mailsort-theme"
    >
      {children}
    </NextThemes>
  );
}

const OPTIONS = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

const subscribe = () => () => {};

/** Light, dark or follow the device. Three buttons, one of them pressed. */
export function ThemeToggle({
  className,
  showLabels = false,
}: {
  className?: string;
  showLabels?: boolean;
}) {
  const { theme, setTheme } = useTheme();
  // The stored choice only exists in the browser; render neutral until then
  // so the server and first client render agree.
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const current = mounted ? (theme ?? "light") : null;

  return (
    <div
      role="group"
      aria-label="Colour theme"
      className={cn(
        "bg-muted items-center gap-0.5 rounded-lg p-0.5",
        showLabels ? "flex" : "inline-flex",
        className,
      )}
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = current === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            aria-label={showLabels ? undefined : label}
            title={label}
            onClick={() => setTheme(value)}
            className={cn(
              "focus-visible:ring-ring/50 inline-flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-[color,background-color,box-shadow] duration-150 outline-none focus-visible:ring-2",
              showLabels ? "min-w-0 flex-1 px-1" : "w-8",
              active
                ? "bg-card text-foreground shadow-card"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {/* With room for words only, the words carry it; icons alone need a label. */}
            {showLabels ? label : <Icon className="size-3.5" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
