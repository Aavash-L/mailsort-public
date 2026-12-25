import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Folder, Mailbox, Rule } from "@/lib/db/types";

/**
 * The context decides what the classifier is allowed to see and do for a
 * given mailbox: which folders exist, which rules apply, and where new
 * folders may be created.
 */

let folders: Folder[] = [];
let rules: Rule[] = [];
const orFilters: string[] = [];

/** The billing row the context reads for the current allowance period. */
const billingRow = {
  org_id: "org-1",
  plan: "pro",
  status: "active",
  seats: 1,
  usage_period_start: "2026-09-01T00:00:00Z",
  usage_period_end: null,
  current_period_start: null,
  current_period_end: null,
  emails_sorted_in_period: 0,
  emails_sorted_lifetime: 0,
  ai_requests_in_period: 0,
  reserved_units: 0,
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        update: () => builder,
        maybeSingle: async () => ({
          data: table === "billing" ? billingRow : null,
        }),
        or: (filter: string) => {
          orFilters.push(filter);
          return builder;
        },
        returns: async () => ({
          data: table === "folders" ? folders : rules,
        }),
      };
      return builder;
    },
  }),
}));

const { buildSortingContext } = await import("@/lib/sorting/context");

function folder(path: string, overrides: Partial<Folder> = {}): Folder {
  return {
    id: `folder-${path}`,
    org_id: "org-1",
    mailbox_id: "mb-1",
    parent_id: null,
    provider_folder_id: `label-${path}`,
    name: path.split("/").pop()!,
    path,
    kind: "managed",
    origin: "ai",
    is_active: true,
    message_count: 0,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  };
}

function mailbox(overrides: Partial<Mailbox> = {}): Mailbox {
  return {
    id: "mb-1",
    org_id: "org-1",
    user_id: "user-1",
    provider: "gmail",
    kind: "personal",
    email_address: "sam@example.com",
    display_name: "Sam",
    provider_account_id: "sub-1",
    provider_tenant_id: null,
    scopes: [],
    status: "active",
    onboarding_state: "confirmed",
    sort_enabled: true,
    auto_create_folders: true,
    keep_in_inbox: false,
    sort_after_read: false,
    min_emails_for_folder: 2,
    confidence_threshold: 0.85,
    review_folder_id: "folder-Review",
    last_synced_at: null,
    last_error: null,
    connected_at: null,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  orFilters.length = 0;
  rules = [];
  folders = [
    folder("INBOX", { kind: "system" }),
    folder("Receipts"),
    folder("Clients"),
    folder("Clients/Acme"),
    folder("Review", { kind: "review" }),
  ];
});

describe("buildSortingContext", () => {
  it("offers managed folders and leaves system folders out", async () => {
    const context = await buildSortingContext(mailbox());
    expect(context.folderPaths).toContain("Receipts");
    expect(context.folderPaths).toContain("Clients/Acme");
    expect(context.folderPaths).not.toContain("INBOX");
  });

  it("finds the review folder by kind", async () => {
    const context = await buildSortingContext(mailbox());
    expect(context.reviewFolderPath).toBe("Review");
  });

  it("falls back to a sane review path when none is marked", async () => {
    folders = folders.filter((f) => f.kind !== "review");
    const context = await buildSortingContext(
      mailbox({ review_folder_id: null }),
    );
    expect(context.reviewFolderPath).toBe("Review");
  });

  /** A new folder must never be created as a sibling of the review folder. */
  it("excludes the review folder from the roots new folders may use", async () => {
    const context = await buildSortingContext(mailbox());
    expect(context.approvedRoots).toContain("Clients");
    expect(context.approvedRoots).toContain("Receipts");
    expect(context.approvedRoots).not.toContain("Review");
  });

  it("derives roots from nested paths without duplicating them", async () => {
    folders.push(folder("Clients/Globex"));
    const context = await buildSortingContext(mailbox());
    expect(context.approvedRoots.filter((r) => r === "Clients")).toHaveLength(1);
  });

  it("asks for org-wide rules as well as this mailbox's own", async () => {
    await buildSortingContext(mailbox());
    expect(orFilters[0]).toBe("mailbox_id.eq.mb-1,mailbox_id.is.null");
  });

  it("carries the mailbox's own thresholds rather than a global default", async () => {
    const context = await buildSortingContext(
      mailbox({ confidence_threshold: 0.95, auto_create_folders: false }),
    );
    expect(context.confidenceThreshold).toBe(0.95);
    expect(context.autoCreateFolders).toBe(false);
  });

  it("reads the threshold as a number, not the string Postgres returns", async () => {
    const context = await buildSortingContext(
      mailbox({ confidence_threshold: "0.9" as unknown as number }),
    );
    expect(context.confidenceThreshold).toBe(0.9);
    expect(typeof context.confidenceThreshold).toBe("number");
  });
});
