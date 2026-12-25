import type { MessageStructureObject } from "imapflow";

/**
 * The IMAP equivalent of Gmail's `snippet` and Graph's `bodyPreview`.
 *
 * Those providers compute the preview server-side; IMAP makes us fetch it. So
 * we fetch as little as possible: one text part, the first few KB, via
 * BODY.PEEK so the message is not marked read. Never the whole message and
 * never an attachment. The result goes to the classifier and nowhere else.
 */

export const PREVIEW_CHARS = 500;

/**
 * Bytes to ask for. Base64 inflates by a third and HTML is mostly markup, so
 * 500 characters of prose needs several times that on the wire.
 */
export const PREVIEW_FETCH_BYTES = 4096;

export interface PreviewPart {
  part: string;
  html: boolean;
  encoding: string;
  charset: string;
}

/** The first readable text part, preferring plain text to HTML. */
export function choosePreviewPart(structure: MessageStructureObject | undefined): PreviewPart | null {
  if (!structure) return null;
  const plain = findPart(structure, "text/plain");
  const chosen = plain ?? findPart(structure, "text/html");
  if (!chosen) return null;

  return {
    // A single-part message has no part number; its body is section "1".
    part: chosen.part ?? "1",
    html: chosen.type.toLowerCase() === "text/html",
    encoding: (chosen.encoding ?? "7bit").toLowerCase(),
    charset: (chosen.parameters?.charset ?? "utf-8").toLowerCase(),
  };
}

function findPart(node: MessageStructureObject, type: string): MessageStructureObject | null {
  const nodeType = node.type.toLowerCase();
  if (nodeType === type && !isAttachment(node)) return node;
  // A forwarded message's text belongs to someone else; do not preview it.
  if (nodeType === "message/rfc822") return null;
  for (const child of node.childNodes ?? []) {
    const found = findPart(child, type);
    if (found) return found;
  }
  return null;
}

function isAttachment(node: MessageStructureObject): boolean {
  return (node.disposition ?? "").toLowerCase() === "attachment";
}

/** Anything a person would call an attachment, from the structure alone. */
export function hasAttachments(structure: MessageStructureObject | undefined): boolean {
  if (!structure) return false;
  if (isAttachment(structure)) return true;
  if (structure.dispositionParameters?.filename || structure.parameters?.name) {
    const type = structure.type.toLowerCase();
    if (!type.startsWith("multipart/")) return true;
  }
  return (structure.childNodes ?? []).some(hasAttachments);
}

/** Decodes a truncated, still-transfer-encoded part into at most 500 characters. */
export function decodePreview(bytes: Buffer, part: PreviewPart): string {
  let decoded: Buffer;
  if (part.encoding === "base64") {
    // The fetch cut the part mid-stream; drop the incomplete final quantum.
    const clean = bytes.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, "");
    decoded = Buffer.from(clean.slice(0, clean.length - (clean.length % 4)), "base64");
  } else if (part.encoding === "quoted-printable") {
    decoded = decodeQuotedPrintable(bytes.toString("latin1"));
  } else {
    decoded = bytes;
  }

  let text = decodeCharset(decoded, part.charset);
  if (part.html) text = stripHtml(text);
  return text.replace(/\s+/g, " ").trim().slice(0, PREVIEW_CHARS);
}

function decodeQuotedPrintable(input: string): Buffer {
  const withoutSoftBreaks = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < withoutSoftBreaks.length; i++) {
    const char = withoutSoftBreaks[i]!;
    const hex = withoutSoftBreaks.slice(i + 1, i + 3);
    if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else if (char === "=" && i >= withoutSoftBreaks.length - 2) {
      // Truncated escape at the end of the fetched range.
      break;
    } else {
      bytes.push(char.charCodeAt(0) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeCharset(bytes: Buffer, charset: string): string {
  try {
    // fatal: false turns a multi-byte character cut by the range into U+FFFD
    // rather than an exception.
    return new TextDecoder(charset, { fatal: false }).decode(bytes).replace(/�+$/, "");
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?(<\/\1>|$)/gi, " ")
    .replace(/<[^>]*>?/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
      if (entity.startsWith("#x")) return safeCodePoint(parseInt(entity.slice(2), 16));
      if (entity.startsWith("#")) return safeCodePoint(parseInt(entity.slice(1), 10));
      return ENTITIES[entity.toLowerCase()] ?? match;
    });
}

function safeCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
}
