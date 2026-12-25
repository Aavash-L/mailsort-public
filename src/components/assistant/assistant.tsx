"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ArrowUp, FolderPlus, PenLine, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * "Ask Mailsort": the plain-English editor, available from every page once a
 * mailbox is set up. It never changes anything by itself — each answer comes
 * back as a preview, and only Apply saves it. It also answers questions about
 * recent mail, showing the messages each answer rests on.
 */

export interface AssistantMailbox {
  id: string;
  address: string;
}

interface FolderOperation {
  op: "create" | "rename" | "remove";
  path: string;
  new_path: string;
  move_messages_to: string;
  reason: string;
}

interface Proposal {
  reply: string;
  create: Array<{
    name: string;
    action: "move" | "leave_in_inbox";
    folder_path: string;
    match: "all" | "any";
    conditions: Array<{ field: string; op: string; value: string }>;
  }>;
  delete_rule_names: string[];
  folder_operations: FolderOperation[];
}

interface AnswerItem {
  title: string;
  detail: string;
  maybe: boolean;
  from: string | null;
  subject: string | null;
  receivedAt: string | null;
}

interface MailAnswer {
  text: string;
  items: AnswerItem[];
  scanned: number;
  truncated: boolean;
}

type ProposalState = "pending" | "applying" | "applied" | "dismissed" | "superseded";

type Message =
  | { id: number; role: "user"; text: string; removed?: boolean }
  | {
      id: number;
      role: "assistant";
      text: string;
      proposal: Proposal | null;
      state: ProposalState;
      outcome?: string[];
      answer?: MailAnswer;
    }
  | { id: number; role: "error"; text: string };

const AssistantContext = createContext<{ open: (mailboxId?: string) => void } | null>(null);

export function useAssistant() {
  return useContext(AssistantContext);
}

const SUGGESTIONS = [
  "How many internships did I apply to today?",
  "Put anything from Stripe in a Payments folder",
  "Leave mail from my family in the inbox",
  "Rename Receipts to Purchases",
];

let nextId = 1;

export function AssistantProvider({
  mailboxes,
  children,
}: {
  mailboxes: AssistantMailbox[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(mailboxes[0]?.id ?? null);
  // One conversation per mailbox, kept while moving around the app.
  const [threads, setThreads] = useState<Record<string, Message[]>>({});
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [quota, setQuota] = useState<{ used: number; limit: number | null } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // The mailbox page you are on is the one you most likely mean.
  const onMailbox = pathname.match(/^\/app\/mailbox\/([^/]+)/)?.[1] ?? null;
  const [lastRoute, setLastRoute] = useState(onMailbox);
  if (onMailbox !== lastRoute) {
    setLastRoute(onMailbox);
    if (onMailbox && mailboxes.some((m) => m.id === onMailbox)) setSelected(onMailbox);
  }
  const current = mailboxes.find((m) => m.id === selected) ?? mailboxes[0] ?? null;
  const thread = current ? (threads[current.id] ?? []) : [];

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [thread.length, busy, open]);

  // Setup has its own conversation; two assistants on one screen is noise.
  const hidden = pathname.startsWith("/app/onboarding") || mailboxes.length === 0;

  const update = (mailboxId: string, fn: (messages: Message[]) => Message[]) =>
    setThreads((all) => ({ ...all, [mailboxId]: fn(all[mailboxId] ?? []) }));

  async function send(text: string) {
    const instruction = text.trim();
    if (!instruction || busy || !current) return;
    const mailboxId = current.id;
    const history = thread.flatMap((m): Array<{ role: "user" | "assistant"; content: string }> =>
      m.role === "user"
        ? m.removed
          ? []
          : [{ role: "user" as const, content: m.text }]
        : m.role === "assistant"
          ? [{
              role: "assistant" as const,
              content:
                m.text +
                // Only a suggested change can have been applied or not.
                (!m.proposal
                  ? ""
                  : m.state === "applied"
                  ? " (Applied.)"
                  : m.state === "dismissed" || m.state === "superseded"
                    ? " (Not applied.)"
                    : ""),
            }]
          : [],
    );
    setDraft("");
    const userId = nextId++;
    update(mailboxId, (m) => [...m, { id: userId, role: "user", text: instruction }]);
    setBusy(true);
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction,
          history,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (json.aiQuota ?? json.quota) {
        const q = json.aiQuota ?? json.quota;
        setQuota({ used: q.used, limit: q.limit });
      }
      if (json.code === "blocked") {
        // Take the message off screen and out of the conversation.
        update(mailboxId, (m) =>
          m.map((x) =>
            x.id === userId && x.role === "user"
              ? { ...x, text: "Message removed", removed: true }
              : x,
          ),
        );
      }
      if (!response.ok) throw new Error(json.error ?? "That didn't work. Try saying it another way.");
      if (json.answer) {
        const answer = json.answer as MailAnswer;
        update(mailboxId, (m) => [
          ...m,
          { id: nextId++, role: "assistant", text: answer.text, proposal: null, state: "dismissed", answer },
        ]);
        return;
      }
      const proposal = json.proposal as Proposal;
      const changes = hasChanges(proposal);
      update(mailboxId, (m) => [
        // A newer suggestion replaces any older one still waiting, so two
        // versions of the same change can never both be applied.
        ...m.map((x) =>
          changes && x.role === "assistant" && x.state === "pending"
            ? { ...x, state: "superseded" as const }
            : x,
        ),
        {
          id: nextId++,
          role: "assistant",
          text: proposal.reply,
          proposal: changes ? proposal : null,
          state: changes ? "pending" : "dismissed",
        },
      ]);
    } catch (e) {
      update(mailboxId, (m) => [
        ...m,
        { id: nextId++, role: "error", text: e instanceof Error ? e.message : "Something went wrong" },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function apply(mailboxId: string, messageId: number, proposal: Proposal) {
    const setState = (state: ProposalState, outcome?: string[]) =>
      update(mailboxId, (m) =>
        m.map((x) => (x.id === messageId && x.role === "assistant" ? { ...x, state, outcome } : x)),
      );
    setState("applying");
    try {
      const response = await fetch(`/api/mailbox/${mailboxId}/rules`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposal }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error ?? "That didn't work");
      setState("applied", [...(json.folderChanges ?? []), ...(json.problems ?? [])]);
      toast.success("Changes saved.");
      router.refresh();
    } catch (e) {
      setState("pending");
      update(mailboxId, (m) => [
        ...m,
        { id: nextId++, role: "error", text: e instanceof Error ? e.message : "Something went wrong" },
      ]);
    }
  }

  function openFor(mailboxId?: string) {
    if (mailboxId && mailboxes.some((m) => m.id === mailboxId)) setSelected(mailboxId);
    setOpen(true);
  }

  return (
    <AssistantContext.Provider value={hidden ? null : { open: openFor }}>
      {children}

      {hidden ? null : (
        <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
          <DialogPrimitive.Trigger
            className={cn(
              "bg-primary text-primary-foreground shadow-lift focus-visible:ring-ring/50 fixed right-4 z-30 inline-flex h-11 items-center gap-2 rounded-full pr-4 pl-3.5 text-sm font-medium transition-[transform,background-color] duration-150 outline-none hover:-translate-y-px focus-visible:ring-3 sm:right-6",
              "bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:bottom-6",
            )}
          >
            <Sparkles className="size-4" aria-hidden="true" />
            Ask Mailsort
          </DialogPrimitive.Trigger>

          <DialogPrimitive.Portal>
            <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
            <DialogPrimitive.Popup
              className="bg-card border-border fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l shadow-xl transition-transform duration-[220ms] ease-calm outline-none data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full sm:w-[26rem]"
            >
              <header className="border-border flex items-start gap-3 border-b px-4 py-3">
                <span className="bg-accent text-accent-foreground mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg">
                  <Sparkles className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <DialogPrimitive.Title className="text-base font-semibold">Ask Mailsort</DialogPrimitive.Title>
                  <DialogPrimitive.Description className="text-muted-foreground text-xs text-pretty">
                    Ask about recent mail, or change how it&apos;s organized. You&apos;ll see every change before it&apos;s saved.
                  </DialogPrimitive.Description>
                </div>
                <DialogPrimitive.Close
                  aria-label="Close"
                  className="hover:bg-muted focus-visible:ring-ring/40 grid size-8 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-3"
                >
                  <X className="size-4" />
                </DialogPrimitive.Close>
              </header>

              {mailboxes.length > 1 ? (
                <div className="border-border border-b px-4 py-2.5">
                  <label className="text-muted-foreground flex items-center gap-2 text-xs">
                    Mailbox
                    <select
                      value={current?.id ?? ""}
                      onChange={(e) => setSelected(e.target.value)}
                      disabled={busy}
                      className="border-input bg-card text-foreground focus-visible:ring-ring/40 h-8 min-w-0 flex-1 truncate rounded-md border px-2 text-sm outline-none focus-visible:ring-3"
                    >
                      {mailboxes.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.address}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : current ? (
                <p className="border-border text-muted-foreground truncate border-b px-4 py-2 text-xs">
                  For {current.address}
                </p>
              ) : null}

              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
                {thread.length === 0 ? (
                  <div className="space-y-4">
                    <p className="text-sm leading-relaxed text-pretty">
                      Ask about your recent mail, or tell me how you&apos;d like
                      things organized. New rules apply to mail from here on;
                      renaming or removing a folder also moves the mail already
                      in it. Nothing is ever deleted.
                    </p>
                    <div className="flex flex-col items-start gap-2">
                      {SUGGESTIONS.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => void send(s)}
                          disabled={busy}
                          className="border-border hover:bg-muted focus-visible:ring-ring/40 rounded-lg border px-3 py-1.5 text-left text-sm transition-colors duration-150 outline-none focus-visible:ring-3"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <ul className="space-y-3">
                    {thread.map((message) => (
                      <li key={message.id} className="ms-fade-in">
                        {message.role === "user" ? (
                          <p
                            className={cn(
                              "ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2 text-sm text-pretty",
                              message.removed
                                ? "border-border text-muted-foreground border italic"
                                : "bg-primary text-primary-foreground",
                            )}
                          >
                            {message.text}
                          </p>
                        ) : message.role === "error" ? (
                          <p className="text-destructive bg-danger-soft w-fit max-w-[95%] rounded-2xl rounded-bl-md px-3.5 py-2 text-sm text-pretty">
                            {message.text}
                          </p>
                        ) : (
                          <div className="max-w-[95%] space-y-2">
                            <p className="bg-muted w-fit rounded-2xl rounded-bl-md px-3.5 py-2.5 text-sm leading-relaxed text-pretty">
                              {message.text}
                            </p>
                            {message.answer ? <AnswerList answer={message.answer} /> : null}
                            {message.proposal && current ? (
                              <ProposalCard
                                proposal={message.proposal}
                                state={message.state}
                                outcome={message.outcome}
                                onApply={() => void apply(current.id, message.id, message.proposal!)}
                                onDismiss={() =>
                                  update(current.id, (m) =>
                                    m.map((x) =>
                                      x.id === message.id && x.role === "assistant" ? { ...x, state: "dismissed" } : x,
                                    ),
                                  )
                                }
                              />
                            ) : null}
                          </div>
                        )}
                      </li>
                    ))}
                    {busy ? (
                      <li className="text-muted-foreground animate-pulse text-sm" role="status">
                        Thinking it through…
                      </li>
                    ) : null}
                  </ul>
                )}
                <div ref={endRef} />
              </div>

              <form
                className="border-border border-t p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(draft);
                }}
              >
                <div className="relative">
                  <Textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send(draft);
                      }
                    }}
                    rows={2}
                    maxLength={1000}
                    disabled={busy || !current}
                    aria-label="Message"
                    placeholder="e.g. Move newsletters into a Reading folder"
                    className="resize-none pr-12"
                  />
                  <Button
                    type="submit"
                    size="icon-sm"
                    className="absolute right-2 bottom-2"
                    disabled={busy || !draft.trim()}
                    aria-label="Send"
                  >
                    <ArrowUp />
                  </Button>
                </div>
                <p className="text-muted-foreground mt-1.5 text-[11px] tabular-nums">
                  Each message uses one Ask Mailsort message
                  {quota?.limit != null ? ` · ${Math.min(quota.used, quota.limit)} of ${quota.limit} used` : ""}.
                </p>
              </form>
            </DialogPrimitive.Popup>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      )}
    </AssistantContext.Provider>
  );
}

/** A button that opens the assistant, for places that mention it. */
export function AskMailsortButton({
  mailboxId,
  children = "Ask Mailsort",
  className,
}: {
  mailboxId?: string;
  children?: React.ReactNode;
  className?: string;
}) {
  const assistant = useAssistant();
  if (!assistant) return null;
  return (
    <Button variant="outline" className={className} onClick={() => assistant.open(mailboxId)}>
      <Sparkles data-icon="inline-start" />
      {children}
    </Button>
  );
}

/**
 * The answer is one line; the list behind it is one tap away rather than a
 * wall of text. Each item names the email it came from, so it can be checked.
 */
function AnswerList({ answer }: { answer: MailAnswer }) {
  const [open, setOpen] = useState(false);
  const sure = answer.items.filter((item) => !item.maybe);
  const maybe = answer.items.filter((item) => item.maybe);
  const scanned = `Looked at ${answer.scanned} ${answer.scanned === 1 ? "email" : "emails"}${
    answer.truncated ? ", the most recent only" : ""
  }`;

  if (answer.items.length === 0) {
    return <p className="text-muted-foreground px-1 text-xs">{scanned}</p>;
  }

  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open
          ? "Hide list"
          : sure.length > 0
            ? `Show all ${sure.length}${maybe.length ? ` (+${maybe.length} maybe)` : ""}`
            : `Show ${maybe.length} possible`}
      </Button>
      {open ? (
        <div className="bg-card border-border ms-fade-in rounded-xl border px-3 py-2.5 text-sm">
          <ItemGroup items={sure} />
          {maybe.length > 0 ? (
            <>
              <p className="text-muted-foreground mt-3 mb-1.5 text-[11px] font-medium tracking-wide uppercase">
                Might also count
              </p>
              <ItemGroup items={maybe} />
            </>
          ) : null}
          <p className="text-muted-foreground border-border mt-3 border-t pt-2 text-xs">{scanned}.</p>
        </div>
      ) : null}
    </div>
  );
}

function ItemGroup({ items }: { items: AnswerItem[] }) {
  if (items.length === 0) return null;
  return (
    <ol className="space-y-1.5">
      {items.map((item, i) => (
        <li key={i} className="flex min-w-0 gap-2">
          <span className="text-muted-foreground w-5 shrink-0 text-right tabular-nums">{i + 1}.</span>
          <span className="min-w-0">
            <span className="font-medium">{item.title}</span>
            {item.detail ? <span className="text-muted-foreground"> · {item.detail}</span> : null}
            {item.subject ? (
              <span className="text-muted-foreground block truncate text-xs" title={item.subject}>
                {item.subject}
                {item.receivedAt
                  ? ` · ${new Date(item.receivedAt).toLocaleTimeString(undefined, {
                      hour: "numeric",
                      minute: "2-digit",
                    })}`
                  : ""}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function hasChanges(proposal: Proposal): boolean {
  return (
    proposal.create.length > 0 ||
    proposal.delete_rule_names.length > 0 ||
    (proposal.folder_operations?.length ?? 0) > 0
  );
}

function ProposalCard({
  proposal,
  state,
  outcome,
  onApply,
  onDismiss,
}: {
  proposal: Proposal;
  state: ProposalState;
  outcome?: string[];
  onApply: () => void;
  onDismiss: () => void;
}) {
  const operations = proposal.folder_operations ?? [];
  const destructive = operations.some((o) => o.op === "remove");

  return (
    <div className="bg-card border-border rounded-xl border p-3 text-sm">
      <p className="text-muted-foreground mb-2 text-[11px] font-medium tracking-wide uppercase">
        Proposed changes
      </p>
      <ul className="space-y-1.5">
        {operations.map((operation, i) => (
          <li key={`f${i}`} className="flex gap-2">
            {operation.op === "remove" ? (
              <Trash2 className="text-destructive mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            ) : operation.op === "rename" ? (
              <PenLine className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <FolderPlus className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words">
              {describeOperation(operation)}
              {operation.reason ? (
                <span className="text-muted-foreground block text-xs">{operation.reason}</span>
              ) : null}
            </span>
          </li>
        ))}
        {proposal.create.map((rule, i) => (
          <li key={`r${i}`} className="break-words">
            <span className="font-medium">{rule.name}</span>
            <span className="text-muted-foreground">
              {rule.action === "leave_in_inbox" ? " — left in your inbox" : ` → ${rule.folder_path}`}
            </span>
          </li>
        ))}
        {proposal.delete_rule_names.length > 0 ? (
          <li className="text-muted-foreground break-words">
            Removes {proposal.delete_rule_names.length === 1 ? "rule" : "rules"}:{" "}
            {proposal.delete_rule_names.join(", ")}
          </li>
        ) : null}
      </ul>

      {destructive && state === "pending" ? (
        <p className="text-muted-foreground mt-2 text-xs text-pretty">
          Removing a folder never deletes mail — everything in it is moved first.
        </p>
      ) : null}

      <div className="mt-3">
        {state === "applied" ? (
          <div className="space-y-1">
            <p className="text-primary text-xs font-medium">Applied.</p>
            {outcome?.map((line, i) => (
              <p key={i} className="text-muted-foreground text-xs text-pretty">
                {line}
              </p>
            ))}
          </div>
        ) : state === "dismissed" ? (
          <p className="text-muted-foreground text-xs">Not applied.</p>
        ) : state === "superseded" ? (
          <p className="text-muted-foreground text-xs">Replaced by the newer suggestion below.</p>
        ) : (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={destructive ? "destructive" : "default"}
              onClick={onApply}
              disabled={state === "applying"}
            >
              {state === "applying" ? "Applying…" : destructive ? "Yes, make these changes" : "Apply"}
            </Button>
            <Button size="sm" variant="ghost" onClick={onDismiss} disabled={state === "applying"}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Plain description of one folder change, in the user's own terms. */
function describeOperation(operation: FolderOperation): string {
  if (operation.op === "create") return `Create ${operation.path}`;
  if (operation.op === "rename") return `Rename ${operation.path} to ${operation.new_path}`;
  const destination = operation.move_messages_to?.trim();
  return destination
    ? `Remove ${operation.path}, moving its mail to ${destination}`
    : `Remove ${operation.path}, moving its mail back to your inbox`;
}
