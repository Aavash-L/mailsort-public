import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { adapterForMailboxId } from "@/lib/providers";
import { reconcileFolders } from "@/lib/folders/reconcile";
import { profileMailboxFolders } from "@/lib/folders/profile";
import { adoptExistingPlan, hasStructureWorthKeeping } from "./adopt";
import { organizationPlanSchema, validatePlan } from "./plan";
import { maxFolders } from "@/lib/billing/plans";
import { billingFor } from "@/lib/billing/stripe";
import { scanMailbox } from "./scan";
import { backfillWindowDays } from "@/lib/billing/plans";
import { draftPlan, editPlan, MAX_TURNS } from "./chat";
import type { ChatTurn } from "./chat";
import type { OrganizationPlan, PlanProblem } from "./plan";
import type { ScanResult } from "./scan";
import type { Json, Mailbox, OnboardingSession } from "@/lib/db/types";
import { anyHate, planTexts } from "@/lib/moderation/hate";

/** A message or plan the hate filter refused. Nothing was saved. */
export class HateBlockedError extends Error {
  constructor() {
    super("blocked");
    this.name = "HateBlockedError";
  }
}

export interface SessionView {
  status: OnboardingSession["status"];
  scan: ScanResult | null;
  plan: OrganizationPlan | null;
  problems: PlanProblem[];
  messages: ChatTurn[];
  error: string | null;
  /** How far back scanning and catch-up reach on this org's plan. */
  catchUpDays: number;
  mailbox: Pick<Mailbox, "id" | "email_address" | "provider" | "onboarding_state">;
}

export async function loadSession(mailboxId: string): Promise<SessionView | null> {
  const db = createAdminSupabase();

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) return null;

  const { data: session } = await db
    .from("onboarding_sessions")
    .select("*")
    .eq("mailbox_id", mailboxId)
    .maybeSingle<OnboardingSession>();

  const plan = parsePlan(session?.plan);
  const billing = await billingFor(mailbox.org_id);
  const ceiling = maxFolders(billing?.plan);

  return {
    status: session?.status ?? "scanning",
    scan: (session?.scan as ScanResult | undefined) ?? null,
    plan,
    problems: plan ? validatePlan(plan, { maxFolders: ceiling }) : [],
    messages: (session?.messages as ChatTurn[] | undefined) ?? [],
    error: session?.error ?? null,
    catchUpDays: backfillWindowDays(billing?.plan),
    mailbox: {
      id: mailbox.id,
      email_address: mailbox.email_address,
      provider: mailbox.provider,
      onboarding_state: mailbox.onboarding_state,
    },
  };
}

/**
 * Scan, then immediately draft. These belong together: a scan with no proposal
 * leaves the user staring at a list of domains with nothing to react to.
 */
export async function runScanAndDraft(
  mailboxId: string,
  options: { mode?: "adopt" | "propose" } = {},
): Promise<SessionView> {
  const db = createAdminSupabase();
  const { adapter, mailbox } = await adapterForMailboxId(mailboxId);

  await upsertSession(mailbox, { status: "scanning", error: null });
  await db
    .from("mailboxes")
    .update({ onboarding_state: "scanning" })
    .eq("id", mailbox.id);

  try {
    const billing = await billingFor(mailbox.org_id);
    const scan = await scanMailbox(adapter, {
      windowDays: backfillWindowDays(billing?.plan),
    });
    const ceiling = maxFolders(billing?.plan);

    await upsertSession(mailbox, {
      status: "drafting",
      scan: scan as unknown as Json,
      scanned_at: new Date().toISOString(),
    });

    /**
     * Their folders are recorded before anything is proposed, so the plan —
     * and later the classifier — works against the mailbox as it really is
     * rather than only the folders we would have created. Read-only: nothing
     * of theirs is renamed, moved or removed.
     */
    await reconcileFolders(mailbox, adapter);
    // What each folder holds, read from the mail already in it. Best effort:
    // a plan with plain folder names is better than no plan.
    await profileMailboxFolders(mailbox, { adapter }).catch((error) =>
      console.error("[onboarding] folder profiling", error),
    );

    /**
     * Somebody with a real folder tree gets it kept, not replaced. Only a
     * mailbox with nothing much to adopt gets a structure proposed at it.
     */
    const adopting =
      options.mode === "adopt" ||
      (options.mode !== "propose" && hasStructureWorthKeeping(scan.existingFolders));

    const drafted = adopting
      ? {
          plan: await adoptExistingPlan({
            mailboxId: mailbox.id,
            existingFolders: scan.existingFolders,
            maxFolders: ceiling,
          }),
          reply: adoptedOpening(scan.existingFolders.length),
        }
      : await draftPlan(
          { scan, mailboxAddress: mailbox.email_address, maxFolders: ceiling },
          { spend: { orgId: mailbox.org_id, mailboxId: mailbox.id } },
        );

    const opening: ChatTurn = {
      role: "assistant",
      content: drafted.reply,
      at: new Date().toISOString(),
    };

    await upsertSession(mailbox, {
      status: "ready",
      plan: drafted.plan as unknown as Json,
      messages: [opening] as unknown as Json,
    });
    await db
      .from("mailboxes")
      .update({ onboarding_state: "planning" })
      .eq("id", mailbox.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    await upsertSession(mailbox, { status: "failed", error: message });
    throw error;
  }

  return (await loadSession(mailboxId))!;
}

function adoptedOpening(count: number): string {
  return (
    `You already have ${count} folders, so I am keeping them rather than ` +
    "proposing a new structure. I read the mail already filed in each one to " +
    "work out what belongs there — the descriptions below are my reading, so " +
    "correct any that are wrong. Ask me to add a folder, or say " +
    "\u201Csuggest a structure instead\u201D if you would rather start fresh."
  );
}

export async function sendChatMessage(params: {
  mailboxId: string;
  message: string;
}): Promise<SessionView> {
  const db = createAdminSupabase();
  const current = await loadSession(params.mailboxId);

  if (!current) throw new Error("Mailbox not found");
  if (!current.plan || !current.scan) {
    throw new Error("There is no plan to edit yet");
  }
  if (current.messages.length >= MAX_TURNS) {
    throw new Error(
      "This conversation has gone on a while. Confirm the plan, then keep " +
        "refining it from the app.",
    );
  }

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", params.mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) throw new Error("Mailbox not found");

  const userTurn: ChatTurn = {
    role: "user",
    content: params.message,
    at: new Date().toISOString(),
  };

  const billing = await billingFor(mailbox.org_id);

  const edited = await editPlan(
    {
      scan: current.scan,
      mailboxAddress: mailbox.email_address,
      plan: current.plan,
      history: current.messages,
      message: params.message,
      maxFolders: maxFolders(billing?.plan),
    },
    { spend: { orgId: mailbox.org_id, mailboxId: mailbox.id } },
  );

  // Checked before anything is saved, so a refused answer leaves no trace.
  if (anyHate([edited.reply, ...planTexts(edited.plan)])) {
    throw new HateBlockedError();
  }

  const assistantTurn: ChatTurn = {
    role: "assistant",
    content: edited.reply,
    at: new Date().toISOString(),
  };

  await upsertSession(mailbox, {
    status: "ready",
    plan: edited.plan as unknown as Json,
    messages: [...current.messages, userTurn, assistantTurn] as unknown as Json,
  });

  return (await loadSession(params.mailboxId))!;
}

/** Direct edits from the preview UI, bypassing the model. */
export async function replacePlan(params: {
  mailboxId: string;
  plan: unknown;
}): Promise<SessionView> {
  const db = createAdminSupabase();
  const parsed = organizationPlanSchema.safeParse(params.plan);
  if (!parsed.success) {
    throw new Error("That is not a valid organization plan");
  }
  if (anyHate(planTexts(parsed.data))) throw new HateBlockedError();

  const { data: mailbox } = await db
    .from("mailboxes")
    .select("*")
    .eq("id", params.mailboxId)
    .maybeSingle<Mailbox>();
  if (!mailbox) throw new Error("Mailbox not found");

  await upsertSession(mailbox, {
    status: "ready",
    plan: parsed.data as unknown as Json,
  });
  return (await loadSession(params.mailboxId))!;
}

function parsePlan(value: Json | null | undefined): OrganizationPlan | null {
  if (!value) return null;
  const parsed = organizationPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

async function upsertSession(
  mailbox: Mailbox,
  patch: Partial<{
    status: OnboardingSession["status"];
    scan: Json;
    plan: Json;
    messages: Json;
    scanned_at: string;
    error: string | null;
  }>,
): Promise<void> {
  const db = createAdminSupabase();
  const { error } = await db.from("onboarding_sessions").upsert(
    {
      org_id: mailbox.org_id,
      mailbox_id: mailbox.id,
      ...patch,
    },
    { onConflict: "mailbox_id" },
  );
  if (error) {
    throw new Error(`Could not save onboarding state: ${error.message}`);
  }
}
