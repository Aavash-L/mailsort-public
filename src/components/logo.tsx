import { cn } from "@/lib/utils";

/** The same mark as app/icon.svg, inline so it follows the text colour. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("text-foreground shrink-0", className)}
    >
      <rect width="32" height="32" rx="7" fill="currentColor" />
      <g
        fill="none"
        className="stroke-background"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="6.5" y="9" width="19" height="14" rx="2.5" />
        <path d="M6.5 11.5 16 18l9.5-6.5" />
      </g>
    </svg>
  );
}
