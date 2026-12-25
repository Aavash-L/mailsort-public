/**
 * Folder paths are the product's lingua franca: "Clients/Acme" means the same
 * thing whether it ends up a nested Gmail label or an Outlook child folder.
 */

export const PATH_SEPARATOR = "/";

/**
 * Characters neither provider tolerates inside a single segment. A slash would
 * be read as nesting, a backslash confuses Outlook, and control characters are
 * rejected outright.
 */
const ILLEGAL_IN_SEGMENT = /[\u0000-\u001f\u007f/\\]/g;

export function splitPath(path: string): string[] {
  return path
    .split(PATH_SEPARATOR)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

export function joinPath(segments: string[]): string {
  return segments.map(sanitizeSegment).filter(Boolean).join(PATH_SEPARATOR);
}

/**
 * Collapses whitespace too, so "Brand  Deals" and "Brand Deals" never become
 * two folders that look identical in the UI.
 */
export function sanitizeSegment(segment: string): string {
  return segment
    .replace(ILLEGAL_IN_SEGMENT, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function normalizePath(path: string): string {
  return joinPath(splitPath(path));
}

/** "Clients/Acme/Invoices" -> ["Clients", "Clients/Acme", "Clients/Acme/Invoices"] */
export function ancestorPaths(path: string): string[] {
  const segments = splitPath(normalizePath(path));
  return segments.map((_, index) =>
    segments.slice(0, index + 1).join(PATH_SEPARATOR),
  );
}

export function parentPath(path: string): string | null {
  const segments = splitPath(normalizePath(path));
  if (segments.length <= 1) return null;
  return segments.slice(0, -1).join(PATH_SEPARATOR);
}

export function leafName(path: string): string {
  const segments = splitPath(normalizePath(path));
  return segments[segments.length - 1] ?? "";
}

/** Case- and spacing-insensitive comparison, for matching existing folders. */
export function pathsEqual(a: string, b: string): boolean {
  return comparablePath(a) === comparablePath(b);
}

export function comparablePath(path: string): string {
  return splitPath(normalizePath(path))
    .map((s) => s.toLowerCase())
    .join(PATH_SEPARATOR);
}
