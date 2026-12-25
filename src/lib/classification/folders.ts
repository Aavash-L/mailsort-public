import { comparablePath, normalizePath, splitPath } from "@/lib/providers/path";

/**
 * Folder resolution has one job: stop the mailbox filling up with near
 * duplicates. "Acme", "Acme Corp" and "acme corp." are one folder, and a
 * brand new folder has to earn its place.
 */

export interface FolderMatch {
  path: string;
  score: number;
  exact: boolean;
}

/** Below this, two names are different things, not spelling variants. */
export const FUZZY_THRESHOLD = 0.82;

export function findBestFolder(
  candidate: string,
  existing: string[],
  threshold = FUZZY_THRESHOLD,
): FolderMatch | null {
  const target = comparablePath(candidate);
  if (!target) return null;

  let best: FolderMatch | null = null;

  for (const path of existing) {
    const compare = comparablePath(path);
    if (compare === target) return { path, score: 1, exact: true };

    // Only compare like with like: "Acme" under Clients is not the same
    // folder as a top-level "Acme".
    if (splitPath(compare).length !== splitPath(target).length) continue;

    const score = pathSimilarity(compare, target);
    if (score >= threshold && (!best || score > best.score)) {
      best = { path, score, exact: false };
    }
  }

  return best;
}

/** Similarity across a whole path, weighted so the leaf matters most. */
export function pathSimilarity(a: string, b: string): number {
  const left = splitPath(a);
  const right = splitPath(b);
  if (left.length !== right.length || left.length === 0) return 0;

  let total = 0;
  let weight = 0;
  for (let i = 0; i < left.length; i++) {
    // Later segments count for more; the leaf is what the user actually reads.
    const w = i + 1;
    total += similarity(left[i]!, right[i]!) * w;
    weight += w;
  }
  return total / weight;
}

/**
 * Normalized Levenshtein, after stripping the corporate noise that makes
 * "Acme" and "Acme Corp." look further apart than they are.
 */
export function similarity(a: string, b: string): number {
  const left = canonicalName(a);
  const right = canonicalName(b);
  if (left === right) return 1;
  if (!left || !right) return 0;

  // "acme" inside "acmecorp" is the common brand-vs-legal-name case.
  if (left.includes(right) || right.includes(left)) {
    return 0.9 + 0.1 * (Math.min(left.length, right.length) / Math.max(left.length, right.length));
  }

  const distance = levenshtein(left, right);
  return 1 - distance / Math.max(left.length, right.length);
}

const NOISE_WORDS = new Set([
  "inc", "llc", "ltd", "co", "corp", "corporation", "company", "gmbh", "plc",
  "the", "and",
]);

export function canonicalName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !NOISE_WORDS.has(word))
    .join("");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1]! + 1,
        previous[j]! + 1,
        previous[j - 1]! + cost,
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

export interface AutoCreateDecision {
  allowed: boolean;
  reason: string;
  /** The path to actually use — an existing near-match wins over a new folder. */
  resolvedPath: string | null;
}

export interface AutoCreateOptions {
  candidatePath: string;
  existingPaths: string[];
  /** Top-level folders the user signed off on during onboarding. */
  approvedRoots: string[];
  autoCreateEnabled: boolean;
  /** How many messages from this entity we have seen, this one included. */
  observedCount: number;
  minObservations: number;
}

/**
 * The three guards from the spec, in the order that matters: never invent a
 * folder outside the approved structure, never invent one that already exists
 * under a slightly different name, and never invent one for a single email.
 */
export function evaluateAutoCreate(
  options: AutoCreateOptions,
): AutoCreateDecision {
  const candidate = normalizePath(options.candidatePath);
  if (!candidate) {
    return { allowed: false, reason: "Empty folder path", resolvedPath: null };
  }

  const existing = findBestFolder(candidate, options.existingPaths);
  if (existing) {
    return {
      allowed: false,
      reason: existing.exact
        ? "Folder already exists"
        : `Matched existing folder "${existing.path}"`,
      resolvedPath: existing.path,
    };
  }

  if (!options.autoCreateEnabled) {
    return {
      allowed: false,
      reason: "Automatic folder creation is off for this mailbox",
      resolvedPath: null,
    };
  }

  if (!isInsideApprovedRoots(candidate, options.approvedRoots)) {
    return {
      allowed: false,
      reason: `"${candidate}" is outside the approved folder structure`,
      resolvedPath: null,
    };
  }

  if (options.observedCount < options.minObservations) {
    return {
      allowed: false,
      reason:
        `Only ${options.observedCount} message(s) from this sender; ` +
        `${options.minObservations} needed before creating a folder`,
      resolvedPath: null,
    };
  }

  return { allowed: true, reason: "New folder approved", resolvedPath: candidate };
}

/**
 * A new folder must be a child of something the user approved. A top-level
 * folder is only allowed when it is itself on the approved list.
 */
export function isInsideApprovedRoots(
  candidate: string,
  approvedRoots: string[],
): boolean {
  if (approvedRoots.length === 0) return false;
  const target = comparablePath(candidate);

  return approvedRoots.some((root) => {
    const prefix = comparablePath(root);
    if (!prefix) return false;
    return target === prefix || target.startsWith(`${prefix}/`);
  });
}
