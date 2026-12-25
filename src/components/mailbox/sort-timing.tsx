"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const OPTIONS = [
  {
    value: false,
    label: "As soon as it arrives",
    hint: "New mail is filed straight away.",
  },
  {
    value: true,
    label: "After I've read it",
    hint: "Unread mail stays in your inbox. Once you open it, it's filed.",
  },
] as const;

/**
 * When mail gets filed. A choice between two plain options rather than a
 * switch, because "on" means nothing until you know what the other one is.
 */
export function SortTiming({
  mailboxId,
  sortAfterRead,
  windowDays,
}: {
  mailboxId: string;
  sortAfterRead: boolean;
  windowDays: number;
}) {
  const router = useRouter();
  const [value, setValue] = useState(sortAfterRead);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(next: boolean) {
    if (next === value || busy) return;
    const previous = value;
    setValue(next);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/timing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sortAfterRead: next }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      toast.success(next ? "Mail will be sorted after you read it." : "Mail will be sorted as it arrives.");
      router.refresh();
    } catch (e) {
      setValue(previous);
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="bg-card border-border rounded-xl border p-4" disabled={busy}>
      <legend className="sr-only">When to sort</legend>
      <p className="text-sm font-semibold" aria-hidden="true">
        When to sort
      </p>
      <div className="mt-3 space-y-2">
        {OPTIONS.map((option) => (
          <label
            key={String(option.value)}
            className={cn(
              "border-border flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors duration-150",
              "has-[:checked]:border-primary/60 has-[:checked]:bg-accent/50 has-[:focus-visible]:ring-ring/40 has-[:focus-visible]:ring-3",
              busy && "cursor-wait opacity-70",
            )}
          >
            <input
              type="radio"
              name={`sort-timing-${mailboxId}`}
              checked={value === option.value}
              onChange={() => void choose(option.value)}
              className="accent-primary mt-0.5 size-4 shrink-0"
            />
            <span>
              <span className="block text-sm font-medium">{option.label}</span>
              <span className="text-muted-foreground block text-xs text-pretty">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="text-muted-foreground mt-3 text-xs text-pretty">
        {value
          ? `Mail you move yourself is left where you put it. Unread mail older than ${windowDays} days is never filed.`
          : "Unread mail that's already waiting is filed the next time you open it."}
      </p>
      {error ? <p className="text-destructive mt-2 text-xs">{error}</p> : null}
    </fieldset>
  );
}
