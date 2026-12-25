import { comparablePath, normalizePath } from "@/lib/providers/path";
import { ClassifierError } from "./classifier";
import { findMatchingRule } from "./rules";
import { evaluateAutoCreate, findBestFolder } from "./folders";
import type { ClassificationJson } from "./classifier";
import type { CachedDecision } from "./sender-cache";
import type {
  ClassificationContext,
  ClassificationOutcome,
  ClassificationSubject,
} from "./types";

/**
 * The four stages, in the order the product promises:
 *
 *   1. rules   — deterministic, and they always win
 *   2. cache   — a sender we already understand, no model call
 *   3. model   — sender, subject, preview, folder list
 *   4. gate    — confident enough to move, or route to Review with a suggestion
 *
 * Stages are injected so this stays a pure function: the unit tests exercise
 * every branch without a database or an API key.
 */
export interface PipelineDeps {
  lookupSender: (params: {
    mailboxId: string;
    senderEmail: string;
  }) => Promise<CachedDecision | null>;

  classify: (params: {
    subject: ClassificationSubject;
    folderPaths: string[];
    approvedRoots: string[];
  }) => Promise<ClassificationJson>;

  /** Messages already filed from this sender, used to gate folder creation. */
  countObservations: (params: {
    mailboxId: string;
    senderEmail: string;
  }) => Promise<number>;
}

export interface PipelineOptions {
  /** Top-level folders the user approved. Defaults to the roots in context. */
  approvedRoots?: string[];
  minObservationsForNewFolder?: number;
}

export async function classifyMessage(
  subject: ClassificationSubject,
  context: ClassificationContext,
  deps: PipelineDeps,
  options: PipelineOptions = {},
): Promise<ClassificationOutcome> {
  const approvedRoots =
    options.approvedRoots ?? topLevelPaths(context.folderPaths);

  /**
   * Review is a destination the *pipeline* chooses when it is not sure. It is
   * not a category, so the model never sees it as an option — offering it lets
   * the model file confidently into Review and skip the confidence gate
   * entirely, which hides uncertainty instead of surfacing it.
   */
  const offeredFolders = context.folderPaths.filter(
    (path) => comparablePath(path) !== comparablePath(context.reviewFolderPath),
  );

  // --- 1. rules -------------------------------------------------------------
  const match = findMatchingRule(subject, context.rules);
  if (match) {
    if (match.action.type === "skip") {
      return leaveAlone(subject, "rule", `Rule "${match.rule.name}" skips this sender`, match.rule.id);
    }
    if (match.action.type === "review") {
      return {
        messageId: subject.messageId,
        folderPath: context.reviewFolderPath,
        source: "rule",
        confidence: 1,
        reason: `Rule "${match.rule.name}" sends this to review`,
        createNewFolder: false,
        suggestedPath: match.action.folder_path ?? null,
        needsReview: true,
        ruleId: match.rule.id,
      };
    }

    const path = normalizePath(match.action.folder_path ?? "");
    if (path) {
      return {
        messageId: subject.messageId,
        folderPath: path,
        source: "rule",
        // A rule is a statement of intent, not a guess.
        confidence: 1,
        reason: `Matched rule "${match.rule.name}"`,
        createNewFolder: !folderExists(path, context.folderPaths),
        suggestedPath: null,
        needsReview: false,
        ruleId: match.rule.id,
      };
    }
  }

  // --- 2. sender cache ------------------------------------------------------
  const cached = await deps.lookupSender({
    mailboxId: context.mailboxId,
    senderEmail: subject.senderEmail,
  });

  if (cached) {
    // A cached path can go stale if the user renamed or deleted the folder.
    const resolved = findBestFolder(cached.folderPath, context.folderPaths);
    if (resolved) {
      return {
        messageId: subject.messageId,
        folderPath: resolved.path,
        source: "cache",
        confidence: cached.confidence,
        reason:
          cached.decidedBy === "manual"
            ? "You filed mail from this sender here before"
            : "Same sender was filed here before",
        createNewFolder: false,
        suggestedPath: null,
        needsReview: false,
        ruleId: null,
      };
    }
    // Fall through to the model rather than move mail into a folder that is
    // no longer there.
  }

  // --- 3. the model ---------------------------------------------------------
  let result: ClassificationJson;
  try {
    result = await deps.classify({
      subject,
      folderPaths: offeredFolders,
      approvedRoots,
    });
  } catch (error) {
    // A malformed response is not worth retrying and must not lose the
    // message. Park it in Review and let a human decide. Transient failures
    // (rate limits, 5xx) are a different class and propagate to the queue.
    if (error instanceof ClassifierError) {
      return {
        messageId: subject.messageId,
        folderPath: context.reviewFolderPath,
        source: "ai",
        confidence: 0,
        reason: "Could not classify this message automatically",
        createNewFolder: false,
        suggestedPath: null,
        needsReview: true,
        ruleId: null,
      };
    }
    throw error;
  }

  const proposed = normalizePath(result.folder ?? "");
  const confidence = clamp01(result.confidence);

  if (!proposed) {
    return leaveAlone(
      subject,
      "ai",
      result.reason || "No folder fits this message",
      null,
      confidence,
    );
  }

  // --- 4a. resolve the destination -----------------------------------------
  let destination = proposed;
  let createNew = false;
  let gateReason: string | null = null;

  const existing = findBestFolder(proposed, context.folderPaths);
  if (existing) {
    // Even when the model says "new", an existing near-match wins. This is
    // what stops "Acme" and "Acme Corp" both appearing in the sidebar.
    destination = existing.path;
  } else {
    const observed = await deps.countObservations({
      mailboxId: context.mailboxId,
      senderEmail: subject.senderEmail,
    });

    const decision = evaluateAutoCreate({
      candidatePath: proposed,
      existingPaths: context.folderPaths,
      approvedRoots,
      autoCreateEnabled: context.autoCreateFolders,
      // The message in hand counts toward the threshold.
      observedCount: observed + 1,
      minObservations: options.minObservationsForNewFolder ?? 2,
    });

    if (decision.allowed && decision.resolvedPath) {
      destination = decision.resolvedPath;
      createNew = true;
    } else if (decision.resolvedPath) {
      destination = decision.resolvedPath;
    } else {
      // We are not willing to create it and there is nothing close enough.
      // Send it to review with the suggestion intact rather than guessing.
      return {
        messageId: subject.messageId,
        folderPath: context.reviewFolderPath,
        source: "ai",
        confidence,
        reason: decision.reason,
        createNewFolder: false,
        suggestedPath: proposed,
        needsReview: true,
        ruleId: null,
      };
    }
    gateReason = decision.reason;
  }

  // --- 4b. the confidence gate ---------------------------------------------
  if (confidence < context.confidenceThreshold) {
    return {
      messageId: subject.messageId,
      folderPath: context.reviewFolderPath,
      source: "ai",
      confidence,
      reason: result.reason || "Not confident enough to file this automatically",
      createNewFolder: false,
      suggestedPath: destination,
      needsReview: true,
      ruleId: null,
    };
  }

  return {
    messageId: subject.messageId,
    folderPath: destination,
    source: "ai",
    confidence,
    reason: result.reason || gateReason || "Classified by model",
    createNewFolder: createNew,
    suggestedPath: null,
    needsReview: false,
    ruleId: null,
  };
}

function leaveAlone(
  subject: ClassificationSubject,
  source: ClassificationOutcome["source"],
  reason: string,
  ruleId: string | null,
  confidence = 1,
): ClassificationOutcome {
  return {
    messageId: subject.messageId,
    folderPath: null,
    source,
    confidence,
    reason,
    createNewFolder: false,
    suggestedPath: null,
    needsReview: false,
    ruleId,
  };
}

function folderExists(path: string, existing: string[]): boolean {
  return findBestFolder(path, existing)?.exact === true;
}

export function topLevelPaths(paths: string[]): string[] {
  const roots = new Set<string>();
  for (const path of paths) {
    const root = path.split("/")[0]?.trim();
    if (root) roots.add(root);
  }
  return [...roots];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
