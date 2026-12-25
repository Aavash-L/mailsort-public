import type { DecisionSource, Rule } from "@/lib/db/types";
import type { MessageMetadata } from "@/lib/providers/types";

/**
 * Everything the pipeline is allowed to see about one message. A body preview
 * may pass through here on its way to the model, but it is never returned in
 * a decision and never written anywhere.
 */
export interface ClassificationSubject {
  messageId: string;
  threadId: string | null;
  senderEmail: string;
  senderName: string | null;
  senderDomain: string;
  recipients: string[];
  subject: string | null;
  receivedAt: Date;
  listId: string | null;
  hasAttachments: boolean;
  currentFolderIds: string[];
  currentFolderPaths: string[];
  /** Provider-supplied preview, capped. Transient — never persisted. */
  bodyPreview?: string | null;
}

export interface FolderChoice {
  path: string;
  /** Absent until the folder exists in the mailbox. */
  providerFolderId: string | null;
}

export interface ClassificationOutcome {
  messageId: string;
  /** Where it should go. Null means "leave it where it is". */
  folderPath: string | null;
  source: DecisionSource;
  confidence: number;
  reason: string;
  /** The model wants a folder that does not exist yet. */
  createNewFolder: boolean;
  /** Set when confidence fell short: what we would have picked. */
  suggestedPath: string | null;
  /** True when the outcome routes to Review rather than the real destination. */
  needsReview: boolean;
  ruleId: string | null;
}

export interface ClassificationContext {
  mailboxId: string;
  orgId: string;
  /** Paths the user approved, in the order they should be offered to the model. */
  folderPaths: string[];
  rules: Rule[];
  confidenceThreshold: number;
  autoCreateFolders: boolean;
  /** Folder used when confidence is short of the threshold. */
  reviewFolderPath: string;
}

export function subjectFromMetadata(
  metadata: MessageMetadata,
): ClassificationSubject {
  const email = metadata.from.email.toLowerCase();
  return {
    messageId: metadata.id,
    threadId: metadata.threadId,
    senderEmail: email,
    senderName: metadata.from.name,
    senderDomain: domainOf(email),
    recipients: metadata.to,
    subject: metadata.subject,
    receivedAt: metadata.receivedAt,
    listId: metadata.listId,
    hasAttachments: metadata.hasAttachments,
    currentFolderIds: metadata.folderIds,
    currentFolderPaths: metadata.folderPaths,
  };
}

export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : email.slice(at + 1).toLowerCase();
}
