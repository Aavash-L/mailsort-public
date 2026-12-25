import { domainOf } from "@/lib/classification/types";
import { ProviderError } from "@/lib/providers/errors";
import type { MailAdapter, MessageMetadata } from "@/lib/providers/types";

/**
 * The onboarding scan. Metadata only — sender, domain, subject, date — for the
 * last 14 days, capped. No bodies are fetched and nothing is moved: this runs
 * before the user has agreed to anything.
 */

export const SCAN_WINDOW_DAYS = 14;
export const SCAN_MESSAGE_CAP = 500;

export interface SenderSummary {
  email: string;
  name: string | null;
  count: number;
}

export interface DomainCluster {
  domain: string;
  count: number;
  senders: SenderSummary[];
  /** A few real subject lines, to ground the model's guess about the domain. */
  sampleSubjects: string[];
  /** Carries List-Id, so almost certainly a mailing list. */
  isMailingList: boolean;
  /** Every message from this domain arrived from a no-reply style address. */
  isAutomated: boolean;
}

export interface ExistingFolder {
  path: string;
  /** How much mail is already filed there, when the provider tells us. */
  messageCount: number | null;
}

export interface ScanResult {
  windowDays: number;
  messagesScanned: number;
  /**
   * Folders the user made themselves, before we arrived. Ignoring these was
   * the fastest way to look presumptuous: proposing "Receipts" to someone who
   * already keeps a "Receipts" label reads as not having looked.
   */
  existingFolders: ExistingFolder[];
  /** True when the mailbox has more mail in the window than we sampled. */
  truncated: boolean;
  clusters: DomainCluster[];
  scannedAt: string;
}

export interface ScanOptions {
  windowDays?: number;
  cap?: number;
  /** Injected so tests do not need a clock. */
  now?: Date;
  onProgress?: (scanned: number) => void;
}

export async function scanMailbox(
  adapter: MailAdapter,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const windowDays = options.windowDays ?? SCAN_WINDOW_DAYS;
  const cap = options.cap ?? SCAN_MESSAGE_CAP;
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);

  // Read the folders first. It is one cheap call and it changes what the
  // model should propose.
  const folders = await adapter.listFolders();
  const existingFolders: ExistingFolder[] = folders
    .filter((folder) => folder.kind === "user")
    .map((folder) => ({ path: folder.path, messageCount: folder.messageCount }))
    .sort((a, b) => (b.messageCount ?? 0) - (a.messageCount ?? 0));

  const collected: MessageMetadata[] = [];
  let pageToken: string | null = null;
  let sawMore = false;

  while (collected.length < cap) {
    let page: Awaited<ReturnType<MailAdapter["listMessages"]>>;
    let fetched: MessageMetadata[];

    try {
      page = await adapter.listMessages({
        since,
        pageToken,
        pageSize: Math.min(100, cap - collected.length),
        // Graph gives us metadata for free while listing; Gmail ignores this.
        includeMetadata: true,
      });

      // Gmail returns bare ids, so fetch the metadata it withheld.
      const missing = page.messages.filter((m) => !m.metadata).map((m) => m.id);
      fetched = missing.length ? await adapter.getMessageMetadata(missing) : [];
    } catch (error) {
      // A busy mailbox can exhaust the provider's quota partway through. Two
      // hundred messages is plenty to propose a folder structure from, so keep
      // what we have and say the sample was cut short rather than losing the
      // whole scan and making the user start again.
      if (error instanceof ProviderError && error.code === "rate_limited" && collected.length > 0) {
        sawMore = true;
        break;
      }
      throw error;
    }

    const byId = new Map(fetched.map((m) => [m.id, m]));
    for (const ref of page.messages) {
      // A provider is free to return more than the page size we asked for, so
      // the cap is enforced here rather than trusted to the request.
      if (collected.length >= cap) {
        sawMore = true;
        break;
      }
      const metadata = ref.metadata ?? byId.get(ref.id);
      if (metadata) collected.push(metadata);
    }

    options.onProgress?.(collected.length);

    pageToken = page.nextPageToken;
    if (!pageToken) break;
    if (collected.length >= cap) {
      sawMore = true;
      break;
    }
  }

  return {
    windowDays,
    messagesScanned: collected.length,
    existingFolders,
    truncated: sawMore,
    clusters: clusterByDomain(collected),
    scannedAt: now.toISOString(),
  };
}

const NOREPLY = /(^|[.\-_+])(no-?reply|donotreply|notifications?|mailer|bounce|automated)/i;

/**
 * Clustering by sender domain is what makes the plan feel personal: the model
 * gets "47 messages from linkedin.com, all mailing list" rather than 500
 * unrelated rows.
 */
export function clusterByDomain(messages: MessageMetadata[]): DomainCluster[] {
  const byDomain = new Map<
    string,
    {
      senders: Map<string, SenderSummary>;
      subjects: string[];
      count: number;
      listCount: number;
      automatedCount: number;
    }
  >();

  for (const message of messages) {
    const email = message.from.email.toLowerCase();
    if (!email) continue;
    const domain = domainOf(email) || "(unknown)";

    let entry = byDomain.get(domain);
    if (!entry) {
      entry = {
        senders: new Map(),
        subjects: [],
        count: 0,
        listCount: 0,
        automatedCount: 0,
      };
      byDomain.set(domain, entry);
    }

    entry.count++;
    if (message.listId) entry.listCount++;
    if (NOREPLY.test(email.split("@")[0] ?? "")) entry.automatedCount++;

    const sender = entry.senders.get(email);
    if (sender) {
      sender.count++;
      sender.name ??= message.from.name;
    } else {
      entry.senders.set(email, {
        email,
        name: message.from.name,
        count: 1,
      });
    }

    // A handful of subjects is enough context; more just costs tokens.
    if (message.subject && entry.subjects.length < 4) {
      entry.subjects.push(message.subject);
    }
  }

  return [...byDomain.entries()]
    .map(([domain, entry]) => ({
      domain,
      count: entry.count,
      senders: [...entry.senders.values()].sort((a, b) => b.count - a.count),
      sampleSubjects: entry.subjects,
      isMailingList: entry.listCount > entry.count / 2,
      isAutomated: entry.automatedCount === entry.count,
    }))
    // Busiest first: the model should spend its attention where the mail is.
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
}

/**
 * A compact rendering of the scan for the model. Long tails are collapsed:
 * a domain that sent one message does not deserve its own line, but the fact
 * that there are two hundred such domains does.
 */
export function describeScan(scan: ScanResult, maxClusters = 40): string {
  const significant = scan.clusters.slice(0, maxClusters);
  const tail = scan.clusters.slice(maxClusters);

  const lines = [
    `${scan.messagesScanned} messages from the last ${scan.windowDays} days` +
      (scan.truncated ? " (sampled — the mailbox has more)" : ""),
    `${scan.clusters.length} distinct sender domains`,
  ];

  const existing = scan.existingFolders ?? [];
  if (existing.length > 0) {
    lines.push(
      "",
      "Folders this person already made for themselves:",
      ...existing
        .slice(0, 25)
        .map(
          (folder) =>
            `- ${folder.path}` +
            (folder.messageCount ? ` (${folder.messageCount} messages)` : " (empty)"),
        ),
    );
    if (existing.length > 25) {
      lines.push(`- ...and ${existing.length - 25} more`);
    }
  } else {
    lines.push("", "This person has no folders of their own yet.");
  }

  lines.push("", "Busiest senders:");

  for (const cluster of significant) {
    const tags = [
      cluster.isMailingList ? "mailing list" : null,
      cluster.isAutomated ? "automated" : null,
    ].filter(Boolean);

    lines.push(
      `- ${cluster.domain} — ${cluster.count} message${cluster.count === 1 ? "" : "s"}` +
        (tags.length ? ` (${tags.join(", ")})` : ""),
    );
    for (const subject of cluster.sampleSubjects.slice(0, 2)) {
      lines.push(`    "${truncate(subject, 80)}"`);
    }
  }

  if (tail.length > 0) {
    const tailCount = tail.reduce((sum, c) => sum + c.count, 0);
    lines.push(
      "",
      `Plus ${tail.length} other domains accounting for ${tailCount} messages.`,
    );
  }

  return lines.join("\n");
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}
