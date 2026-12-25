"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ChatTurn } from "@/lib/onboarding/chat";

/**
 * Prompts built from the plan on screen, not invented ones.
 *
 * These were previously fixed examples about Nike, Adidas and a Travel
 * folder. Next to a plan containing none of those, they read as though the
 * product had not looked at the mailbox at all — which is the one thing this
 * screen has to prove it did.
 */
function suggestionsFor(folders: string[]): string[] {
  const named = folders.filter(
    (f) => f && !/^review$/i.test(f) && !f.includes("/"),
  );
  if (named.length === 0) {
    return ["Add a folder for newsletters", "Keep receipts out of my inbox"];
  }

  const out: string[] = [];
  if (named.length >= 2) out.push(`Merge ${named[0]} and ${named[1]}`);
  out.push(`I don't need ${named[named.length - 1]}`);
  if (named.length >= 1) out.push(`Split ${named[0]} into two folders`);
  return out.slice(0, 3);
}

export function ChatPanel({
  messages,
  pending,
  disabled,
  folders = [],
  onSend,
}: {
  messages: ChatTurn[];
  pending: boolean;
  disabled: boolean;
  /** Folder names from the plan being shown, so prompts match what is there. */
  folders?: string[];
  onSend: (message: string) => void;
}) {
  const SUGGESTIONS = suggestionsFor(folders);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed || pending || disabled) return;
    setDraft("");
    onSend(trimmed);
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex-1 space-y-4 overflow-y-auto">
        {messages.map((turn, i) => (
          <div
            key={i}
            className={
              turn.role === "user"
                ? "bg-primary text-primary-foreground ms-fade-in ml-auto max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2 text-sm"
                : "bg-muted ms-fade-in max-w-[95%] rounded-2xl rounded-bl-md px-3.5 py-2.5 text-sm leading-relaxed text-pretty"
            }
          >
            {turn.content}
          </div>
        ))}

        {pending ? (
          <p className="text-muted-foreground animate-pulse text-sm" role="status">
            Rewriting the plan&hellip;
          </p>
        ) : null}
        <div ref={endRef} />
      </div>

      {messages.length <= 1 && !pending ? (
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((suggestion) => (
            <Button
              key={suggestion}
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => onSend(suggestion)}
            >
              {suggestion}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="relative">
        <Textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          disabled={disabled || pending}
          rows={2}
          placeholder="Tell it how you'd rather things were filed…"
          className="resize-none pr-12"
        />
        <Button
          size="icon-sm"
          className="absolute right-2 bottom-2"
          onClick={submit}
          disabled={disabled || pending || !draft.trim()}
          aria-label="Send"
        >
          <ArrowUp />
        </Button>
      </div>
    </div>
  );
}
