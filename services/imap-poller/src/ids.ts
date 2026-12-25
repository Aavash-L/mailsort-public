/**
 * `<uidvalidity>:<uid>:<folder>`. The folder goes last because IMAP folder
 * names may contain colons; the two numbers never do.
 */

export interface MessageRef {
  folder: string;
  uidValidity: string;
  uid: number;
}

export function encodeMessageId(folder: string, uidValidity: string, uid: number): string {
  return `${uidValidity}:${uid}:${folder}`;
}

export function decodeMessageId(id: string): MessageRef | null {
  const match = /^(\d+):(\d+):(.+)$/s.exec(id);
  if (!match) return null;
  const uid = Number(match[2]);
  if (!Number.isSafeInteger(uid) || uid <= 0) return null;
  return { uidValidity: match[1]!, uid, folder: match[3]! };
}
