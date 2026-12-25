/**
 * Hand-maintained mirror of supabase/migrations. Regenerate with
 * `pnpm db:types` once a project is linked; until then this is the contract.
 */

export type OrgKind = "personal" | "creator" | "accountant" | "business";
export type OrgRole = "owner" | "admin" | "member";
export type MailProvider = "gmail" | "outlook" | "imap";
export type MailboxKind = "personal" | "shared";
export type MailboxStatus =
  | "connecting"
  | "active"
  | "needs_reauth"
  | "paused"
  | "disconnected";
export type OnboardingState =
  | "pending"
  | "scanning"
  | "planning"
  | "confirmed"
  | "backfilling"
  | "ready";
export type FolderKind = "system" | "managed" | "review" | "user";
export type FolderOrigin = "user" | "ai" | "template" | "provider";
export type RuleScope = "org" | "mailbox" | "personal";
export type RuleOrigin = "user" | "ai" | "learned" | "template";
export type DecisionSource = "rule" | "cache" | "ai" | "manual" | "backfill";
export type DecisionStatus =
  | "pending"
  | "applied"
  | "review"
  | "skipped"
  | "failed"
  | "undone";
export type JobStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";
export type ActorType = "user" | "system" | "ai";
export type SubStatus = "active" | "expiring" | "expired" | "failed";
export type BillingPlan =
  | "free"
  | "pro"
  | "creator"
  | "team"
  | "enterprise";
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
export type OnboardingStatus =
  | "scanning"
  | "scanned"
  | "drafting"
  | "ready"
  | "applying"
  | "applied"
  | "failed";

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Org = {
  id: string;
  name: string;
  slug: string;
  kind: OrgKind;
  is_personal: boolean;
  created_at: string;
  updated_at: string;
}

export type User = {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  verified_at: string | null;
  signup_ip: string | null;
  created_at: string;
  updated_at: string;
}

export type Membership = {
  id: string;
  org_id: string;
  user_id: string;
  role: OrgRole;
  created_at: string;
  updated_at: string;
}

export type Mailbox = {
  id: string;
  org_id: string;
  user_id: string | null;
  provider: MailProvider;
  kind: MailboxKind;
  email_address: string;
  display_name: string | null;
  provider_account_id: string;
  provider_tenant_id: string | null;
  scopes: string[];
  status: MailboxStatus;
  onboarding_state: OnboardingState;
  sort_enabled: boolean;
  auto_create_folders: boolean;
  /** Gmail only: label sorted mail but leave it sitting in the inbox. */
  keep_in_inbox: boolean;
  /** Leave unread mail alone; file it once it has been read. */
  sort_after_read: boolean;
  min_emails_for_folder: number;
  confidence_threshold: number;
  review_folder_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  connected_at: string | null;
  created_at: string;
  updated_at: string;
}

export type OAuthTokenRow = {
  id: string;
  org_id: string;
  mailbox_id: string;
  provider: MailProvider;
  refresh_token_secret_id: string;
  access_token_secret_id: string | null;
  access_token_expires_at: string | null;
  scopes: string[];
  tenant_id: string | null;
  last_refreshed_at: string | null;
  refresh_failure_count: number;
  created_at: string;
  updated_at: string;
}

export type Folder = {
  id: string;
  org_id: string;
  mailbox_id: string;
  parent_id: string | null;
  provider_folder_id: string | null;
  name: string;
  path: string;
  kind: FolderKind;
  origin: FolderOrigin;
  is_active: boolean;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export type RuleConditions = {
  match: "all" | "any";
  conditions: Array<{
    field:
      | "sender_email"
      | "sender_domain"
      | "sender_name"
      | "subject"
      | "recipient"
      | "list_id"
      | "has_attachment";
    op:
      | "equals"
      | "not_equals"
      | "contains"
      | "not_contains"
      | "starts_with"
      | "ends_with"
      | "in"
      | "is_true"
      | "is_false";
    value?: string | string[] | boolean;
  }>;
}

/** One distinct Google account ever granted access. Never deleted. */
export type GoogleOAuthSlot = {
  subject_hash: string;
  first_seen_at: string;
};

export type EmailVerification = {
  user_id: string;
  purpose: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  last_sent_at: string;
  created_at: string;
};

export type WaitlistEntry = {
  id: string;
  email: string;
  provider: string;
  created_at: string;
  notified_at: string | null;
};

export type SentAlert = {
  key: string;
  sent_at: string;
};

export type RuleAction = {
  type: "move" | "review" | "skip";
  folder_path?: string;
}

export type Rule = {
  id: string;
  org_id: string;
  mailbox_id: string | null;
  scope: RuleScope;
  name: string;
  description: string | null;
  priority: number;
  enabled: boolean;
  conditions: RuleConditions;
  action: RuleAction;
  origin: RuleOrigin;
  created_by: string | null;
  hit_count: number;
  last_hit_at: string | null;
  created_at: string;
  updated_at: string;
}

export type SenderCacheEntry = {
  /** True once this sender has been filed to more than one folder. */
  conflicted: boolean;
  id: string;
  org_id: string;
  mailbox_id: string;
  sender_email: string;
  sender_domain: string;
  folder_path: string;
  folder_id: string | null;
  confidence: number;
  decided_by: DecisionSource;
  hit_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export type EmailDecision = {
  id: string;
  org_id: string;
  mailbox_id: string;
  provider_message_id: string;
  provider_thread_id: string | null;
  sender_email: string | null;
  sender_domain: string | null;
  subject: string | null;
  received_at: string | null;
  from_folder_path: string | null;
  from_provider_ids: string[];
  to_folder_path: string | null;
  to_folder_id: string | null;
  suggested_path: string | null;
  source: DecisionSource;
  rule_id: string | null;
  confidence: number | null;
  reason: string | null;
  status: DecisionStatus;
  batch_id: string | null;
  applied_at: string | null;
  undone_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export type Correction = {
  id: string;
  org_id: string;
  mailbox_id: string;
  decision_id: string | null;
  provider_message_id: string;
  sender_email: string | null;
  sender_domain: string | null;
  from_folder_path: string | null;
  to_folder_path: string;
  detected_via: "app" | "sync";
  prompted: boolean;
  dismissed: boolean;
  rule_id: string | null;
  created_at: string;
  updated_at: string;
}

export type BackfillMode = "initial" | "resort";

export type BackfillJob = {
  id: string;
  org_id: string;
  mailbox_id: string;
  status: JobStatus;
  mode: BackfillMode;
  window_days: number;
  window_start: string;
  total_estimated: number;
  processed: number;
  sorted: number;
  needs_review: number;
  skipped: number;
  failed: number;
  page_cursor: string | null;
  inngest_run_id: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * The IMAP poller's own bookkeeping, one row per polled mailbox. Written by
 * services/imap-poller as the `mailsort_imap` role; the Worker may only read
 * it, for the admin page. The credentials table beside it is not readable
 * from the Worker at all.
 */
/** What a folder holds, learned from the mail already filed in it. */
export type FolderProfile = {
  id: string;
  org_id: string;
  mailbox_id: string;
  folder_id: string;
  description: string;
  top_domains: string[];
  sample_count: number;
  /** Set when the person corrected our reading; we stop overwriting it. */
  confirmed_by_user: boolean;
  learned_at: string;
  created_at: string;
  updated_at: string;
};

/** Internal only: what a model call cost us. Never a customer billing unit. */
export type AiSpend = {
  id: string;
  org_id: string | null;
  mailbox_id: string | null;
  kind: "classification" | "conversation" | "profiling";
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  succeeded: boolean;
  created_at: string;
};

export type AiSpendDaily = {
  day: string;
  org_id: string;
  reserved_micros: number;
  spent_micros: number;
  updated_at: string;
};

export type ImapPollState = {
  mailbox_id: string;
  org_id: string;
  cursor: Json;
  lease_holder: string | null;
  lease_until: string | null;
  last_polled_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  updated_at: string;
};

export type ProviderSubscription = {
  id: string;
  org_id: string;
  mailbox_id: string;
  provider: MailProvider;
  subscription_id: string | null;
  resource: string | null;
  client_state: string | null;
  history_id: string | null;
  delta_link: string | null;
  /**
   * Opaque DeltaCursor from the provider adapter. Gmail keeps a single
   * history id; Graph needs a delta link per folder, which is why this is
   * jsonb rather than a column per provider.
   */
  delta_state: Json;
  expires_at: string | null;
  status: SubStatus;
  renew_failure_count: number;
  last_renewed_at: string | null;
  last_delta_at: string | null;
  created_at: string;
  updated_at: string;
}

export type Billing = {
  id: string;
  org_id: string;
  plan: BillingPlan;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_price_id: string | null;
  status: string;
  seats: number;
  cancel_at_period_end: boolean;
  current_period_start: string | null;
  current_period_end: string | null;
  usage_period_start: string;
  /** End of the allowance window: the Stripe period for a live subscription. */
  usage_period_end: string | null;
  /** Units held for decisions in flight; quota is used + reserved. */
  reserved_units: number;
  emails_sorted_in_period: number;
  /** Never reset. Backs the free plan's one-time allowance. */
  emails_sorted_lifetime: number;
  ai_requests_in_period: number;
  ai_requests_lifetime: number;
  created_at: string;
  updated_at: string;
}

export type OnboardingSession = {
  id: string;
  org_id: string;
  mailbox_id: string;
  status: OnboardingStatus;
  /** ScanResult from src/lib/onboarding/scan. Metadata only. */
  scan: Json;
  /** OrganizationPlan from src/lib/onboarding/plan. */
  plan: Json | null;
  /** ChatTurn[] — the plain-English conversation, not email content. */
  messages: Json;
  scanned_at: string | null;
  confirmed_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type Invitation = {
  id: string;
  org_id: string;
  email: string;
  role: OrgRole;
  status: InvitationStatus;
  token: string;
  invited_by: string | null;
  accepted_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AuditLogEntry = {
  id: string;
  org_id: string;
  actor_user_id: string | null;
  actor_type: ActorType;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Json;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export type SecurityEvent = {
  id: number;
  event: string;
  user_id: string | null;
  email_hash: string | null;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Json;
  created_at: string;
}

type Insertable<T, Optional extends keyof T> = Omit<T, Optional> &
  Partial<Pick<T, Optional>>;
type Timestamps = "id" | "created_at" | "updated_at";

type TableDef<Row, Insert, Update = Partial<Insert>> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
}

export type Database = {
  public: {
    Tables: {
      email_verifications: TableDef<
        EmailVerification,
        Insertable<EmailVerification, "created_at" | "attempts" | "last_sent_at" | "purpose">
      >;
      google_oauth_slots: TableDef<
        GoogleOAuthSlot,
        Insertable<GoogleOAuthSlot, "first_seen_at">
      >;
      waitlist: TableDef<
        WaitlistEntry,
        Insertable<WaitlistEntry, "id" | "created_at" | "notified_at" | "provider">
      >;
      sent_alerts: TableDef<SentAlert, Insertable<SentAlert, "sent_at">>;
      orgs: TableDef<Org, Insertable<Org, Timestamps | "kind" | "is_personal">>;
      users: TableDef<
        User,
        Insertable<User, "created_at" | "updated_at" | "full_name" | "avatar_url" | "verified_at" | "signup_ip">
      >;
      memberships: TableDef<Membership, Insertable<Membership, Timestamps | "role">>;
      mailboxes: TableDef<Mailbox, Insertable<Mailbox, Timestamps | OptionalMailbox>>;
      oauth_tokens: TableDef<
        OAuthTokenRow,
        Insertable<OAuthTokenRow, Timestamps | OptionalToken>
      >;
      folders: TableDef<Folder, Insertable<Folder, Timestamps | OptionalFolder>>;
      rules: TableDef<Rule, Insertable<Rule, Timestamps | OptionalRule>>;
      sender_cache: TableDef<
        SenderCacheEntry,
        Insertable<SenderCacheEntry, Timestamps | OptionalSender>
      >;
      email_decisions: TableDef<
        EmailDecision,
        Insertable<EmailDecision, Timestamps | OptionalDecision>
      >;
      corrections: TableDef<
        Correction,
        Insertable<Correction, Timestamps | OptionalCorrection>
      >;
      backfill_jobs: TableDef<
        BackfillJob,
        Insertable<BackfillJob, Timestamps | OptionalBackfill>
      >;
      provider_subscriptions: TableDef<
        ProviderSubscription,
        Insertable<ProviderSubscription, Timestamps | OptionalSubscription>
      >;
      billing: TableDef<Billing, Insertable<Billing, Timestamps | OptionalBilling>>;
      audit_log: TableDef<
        AuditLogEntry,
        Insertable<AuditLogEntry, "id" | "created_at" | OptionalAudit>
      >;
      security_events: TableDef<
        SecurityEvent,
        Insertable<
          SecurityEvent,
          "id" | "created_at" | "user_id" | "email_hash" | "ip_address" | "user_agent" | "metadata"
        >
      >;
      invitations: TableDef<
        Invitation,
        Insertable<Invitation, Timestamps | OptionalInvitation>
      >;
      onboarding_sessions: TableDef<
        OnboardingSession,
        Insertable<OnboardingSession, Timestamps | OptionalOnboarding>
      >;
      // Read-only from here: the poller writes it as its own role.
      imap_poll_state: TableDef<ImapPollState, never>;
      ai_spend: TableDef<AiSpend, Insertable<AiSpend, "id" | "created_at" | "succeeded">>;
      ai_spend_daily: TableDef<AiSpendDaily, never>;
      folder_profiles: TableDef<
        FolderProfile,
        Insertable<FolderProfile, Timestamps | "learned_at" | "confirmed_by_user" | "top_domains" | "sample_count">
      >;
    };
    Views: { [_ in never]: never };
    Functions: {
      vault_store_secret: {
        Args: { p_secret: string; p_name: string; p_description?: string };
        Returns: string;
      };
      vault_update_secret: { Args: { p_id: string; p_secret: string }; Returns: void };
      vault_read_secret: { Args: { p_id: string }; Returns: string | null };
      vault_delete_secret: { Args: { p_id: string }; Returns: void };
      purge_mailbox_secrets: { Args: { p_mailbox_id: string }; Returns: void };
      purge_org: { Args: { p_org_id: string }; Returns: void };
      auth_org_ids: { Args: Record<PropertyKey, never>; Returns: string[] };
      auth_is_org_admin: { Args: { p_org: string }; Returns: boolean };
      auth_can_access_mailbox: { Args: { p_mailbox: string }; Returns: boolean };
      generate_org_slug: { Args: { p_seed: string }; Returns: string };
      accept_invitation: { Args: { p_token: string }; Returns: string };
      pending_invitations: { Args: { p_org_id: string }; Returns: Invitation[] };
      expire_stale_invitations: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      create_team_org: {
        Args: { p_name: string; p_kind?: OrgKind };
        Returns: string;
      };
      consume_rate_limit: {
        Args: { p_key: string; p_window_seconds: number; p_limit: number };
        Returns: Array<{ allowed: boolean; used: number; resets_at: string }>;
      };
      sweep_rate_limits: { Args: Record<PropertyKey, never>; Returns: number };
      rate_limit_used: {
        Args: { p_key: string; p_window_seconds: number };
        Returns: number;
      };
      claim_google_slot: {
        Args: { p_subject_hash: string };
        Returns: Array<{ used: number; first_time: boolean }>;
      };
      google_slots_used: { Args: Record<PropertyKey, never>; Returns: number };
      claim_alert: { Args: { p_key: string }; Returns: boolean };
      verify_email_code: {
        Args: {
          p_user_id: string;
          p_hash: string;
          p_max?: number;
          p_purpose?: string;
        };
        Returns: Array<{ ok: boolean; reason: string }>;
      };
      purge_unverified_accounts: { Args: { p_days?: number }; Returns: number };
      increment_ai_requests: {
        Args: { p_org_id: string; p_delta?: number };
        Returns: undefined;
      };
      /** Holds one unit of the sorting allowance. False when it is spent. */
      reserve_sorting_unit: {
        Args: { p_org_id: string; p_limit: number | null; p_lifetime?: boolean };
        Returns: boolean;
      };
      release_sorting_unit: { Args: { p_org_id: string }; Returns: undefined };
      /** Records the decision and spends the held unit in one transaction. */
      commit_sorting_decision: {
        Args: { p_decision: Record<string, unknown> };
        Returns: Array<{ decision_id: string; counted: boolean }>;
      };
      /** "ok" | "org_limit" | "global_limit". */
      reserve_ai_spend: {
        Args: {
          p_org_id: string;
          p_micros: number;
          p_org_cap: number | null;
          p_global_cap: number | null;
        };
        Returns: string;
      };
      settle_ai_spend: {
        Args: { p_org_id: string; p_reserved: number; p_actual: number };
        Returns: undefined;
      };
      /** True the first time a Stripe event id is seen. */
      claim_stripe_event: { Args: { p_id: string; p_type: string }; Returns: boolean };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}

type OptionalMailbox =
  | "user_id" | "kind" | "display_name" | "provider_tenant_id" | "scopes"
  | "status" | "onboarding_state" | "sort_enabled" | "auto_create_folders"
  | "keep_in_inbox" | "sort_after_read"
  | "min_emails_for_folder" | "confidence_threshold" | "review_folder_id"
  | "last_synced_at" | "last_error" | "connected_at";
type OptionalToken =
  | "access_token_secret_id" | "access_token_expires_at" | "scopes"
  | "tenant_id" | "last_refreshed_at" | "refresh_failure_count";
type OptionalFolder =
  | "parent_id" | "provider_folder_id" | "kind" | "origin" | "is_active"
  | "message_count";
type OptionalRule =
  | "mailbox_id" | "scope" | "description" | "priority" | "enabled"
  | "origin" | "created_by" | "hit_count" | "last_hit_at";
type OptionalSender =
  | "folder_id" | "decided_by" | "hit_count" | "last_used_at";
type OptionalDecision =
  | "provider_thread_id" | "sender_email" | "sender_domain" | "subject"
  | "received_at" | "from_folder_path" | "from_provider_ids" | "to_folder_path"
  | "to_folder_id" | "suggested_path" | "rule_id" | "confidence" | "reason"
  | "status" | "batch_id" | "applied_at" | "undone_at" | "error";
type OptionalCorrection =
  | "decision_id" | "sender_email" | "sender_domain" | "from_folder_path"
  | "detected_via" | "prompted" | "dismissed" | "rule_id";
type OptionalBackfill =
  | "status" | "mode" | "window_days" | "total_estimated" | "processed" | "sorted"
  | "needs_review" | "skipped" | "failed" | "page_cursor" | "inngest_run_id"
  | "error" | "started_at" | "finished_at";
type OptionalSubscription =
  | "subscription_id" | "resource" | "client_state" | "history_id"
  | "delta_link" | "delta_state" | "expires_at" | "status"
  | "renew_failure_count" | "last_renewed_at" | "last_delta_at";
type OptionalBilling =
  | "plan" | "stripe_customer_id" | "stripe_subscription_id" | "stripe_price_id"
  | "status" | "seats" | "cancel_at_period_end" | "current_period_start"
  | "current_period_end" | "usage_period_start" | "emails_sorted_in_period"
  | "emails_sorted_lifetime" | "ai_requests_in_period" | "ai_requests_lifetime";
type OptionalInvitation =
  | "role" | "status" | "invited_by" | "accepted_by" | "expires_at"
  | "accepted_at";
type OptionalOnboarding =
  | "status" | "scan" | "plan" | "messages" | "scanned_at" | "confirmed_at"
  | "error";
type OptionalAudit =
  | "actor_user_id" | "actor_type" | "target_type" | "target_id" | "metadata"
  | "ip_address" | "user_agent";
