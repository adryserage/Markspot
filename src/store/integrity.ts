// Signing of the notes and options in the shared folder, with the key of the person's computers.
//
// Anyone who can write to the notes folder can drop or change a file there, but they do not
// have the key, kept outside the folder. So a note carries an integrity field in annotation.json,
// and each message of its thread in turns/<n>.json:
// { sig, zone, context }, the signature of all the rest of the file and of the hash of each capture.
// Versions before 0.6.0 ignore this field, and lose it if they change the note.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { CODEX, type CaptureKind, type Resolution } from "../core/model.ts";

export type PngHashes = Partial<Record<CaptureKind, string>>;
type Integrity = PngHashes & { sig: string };

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const hmac = (key: Buffer, parts: unknown[]) => createHmac("sha256", key).update(JSON.stringify(parts), "utf8").digest("base64url");

function same(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The note as it is written: JSON.parse keeps the order of the fields, so the text is the same when read back. */
function noteSignature(key: Buffer, note: object, hashes: PngHashes): string {
  const { integrity: _integrity, ...signed } = note as { integrity?: unknown };
  return hmac(key, ["markspot-note-v1", JSON.stringify(signed), hashes.zone ?? null, hashes.context ?? null]);
}

/** note with its integrity field. hashes: the hash of each capture (sha256). */
export function signNote<T extends object>(key: Buffer, note: T, hashes: PngHashes): T & { integrity: Integrity } {
  return { ...note, integrity: { ...hashes, sig: noteSignature(key, note, hashes) } };
}

/** The signed hash of each capture, or null: no key, or a note not signed, changed or copied under another id. */
export function verifyNote(key: Buffer | null | undefined, raw: unknown, id: string): PngHashes | null {
  const note = raw as { id?: unknown; integrity?: Partial<Integrity> | null } | null;
  if (!key || typeof note !== "object" || note === null || note.id !== id) return null;
  if (typeof note.integrity !== "object" || note.integrity === null) return null;
  const { sig, zone, context } = note.integrity;
  const hashes: PngHashes = { ...(typeof zone === "string" ? { zone } : {}), ...(typeof context === "string" ? { context } : {}) };
  return same(sig, noteSignature(key, note, hashes)) ? hashes : null;
}

/**
 * The changes of a resolution: the agent applies their reverse when the person asks, so nobody else may write them.
 * The request to undo goes to the agent that made them: Codex is signed. Without an agent, it is Claude Code, as in
 * the signatures of the versions before Codex.
 */
export const signResolution = (key: Buffer, id: string, r: Pick<Resolution, "resolvedAt" | "changes" | "project" | "author">) =>
  hmac(key, ["markspot-resolution-v1", id, r.resolvedAt, r.changes ?? null, r.project ?? null, ...(r.author?.id === CODEX.id ? [CODEX.id] : [])]);

export const resolutionSigned = (key: Buffer | null | undefined, id: string, raw: unknown): boolean =>
  Boolean(key) && same((raw as { sig?: unknown } | null)?.sig, signResolution(key!, id, raw as Resolution));

/** The ticket that the computer which wrote an answer followed for its note at that time. */
export interface AnswerTicket { url: string; origin: string }

/**
 * The answer of a note, apart from its changes, with the ticket it was written for: only a signed one goes to a
 * ticket, and only to that one. An older version neither writes nor reads it.
 */
export const signReply = (key: Buffer, id: string, { resolvedAt, author, reply }: Pick<Resolution, "resolvedAt" | "author" | "reply">, ticket: AnswerTicket | null) =>
  hmac(key, ["markspot-reply-v1", id, resolvedAt, author.kind, author.id, author.name, reply, ...(ticket ? [ticket.url, ticket.origin] : [])]);

/** undefined: not signed. Otherwise the ticket it was written for, or null. */
export function replyTicket(key: Buffer | null | undefined, id: string, raw: unknown): AnswerTicket | null | undefined {
  const { replySig, author, ticket: written } = raw as { replySig?: unknown; author?: unknown; ticket?: { url?: unknown; origin?: unknown } | null };
  if (!key || typeof author !== "object" || author === null) return undefined;
  const ticket = typeof written?.url === "string" && typeof written.origin === "string" ? { url: written.url, origin: written.origin } : null;
  return same(replySig, signReply(key, id, raw as Resolution, ticket)) ? ticket : undefined;
}

/** The link from a note to its ticket: it says where the answers go, so nobody else may write it. */
export const signTicketLink = (key: Buffer, id: string, { url, origin, at }: { url: string; origin: string; at: string }) =>
  hmac(key, ["markspot-ticket-link-v1", id, url, origin, at]);

export const ticketLinkSigned = (key: Buffer | null | undefined, id: string, link: { url: string; origin: string; at: string; sig: string }): boolean =>
  Boolean(key) && same(link.sig, signTicketLink(key!, id, link));

/**
 * One answer on one ticket: the 32 digits of a UUID v4, the same on each of the person's computers. The second half
 * signs the first one: the key alone tells that a comment comes from Markspot, whatever the note, even a deleted one.
 */
export function ticketMark(key: Buffer, id: string, resolvedAt: string, url: string): string {
  const name = hex(key, ["markspot-ticket-mark-v1", id, resolvedAt, url.toLowerCase()]);
  return withCheck(key, `${name.slice(0, 12)}4${name.slice(13, 16)}`);
}
const hex = (key: Buffer, parts: unknown[]) => createHmac("sha256", key).update(JSON.stringify(parts), "utf8").digest("hex");
function withCheck(key: Buffer, name: string): string {
  const check = hex(key, ["markspot-ticket-check-v1", name]);
  return `${name}${((Number.parseInt(check[0]!, 16) & 3) | 8).toString(16)}${check.slice(1, 16)}`;
}
export const isTicketMark = (key: Buffer | null | undefined, mark: string): boolean => Boolean(key) && same(mark, withCheck(key!, mark.slice(0, 16)));

/** The account of a try, without its name: the notes folder can be shared. */
export const signTicketAccount = (key: Buffer, mark: string, account: string) => hmac(key, ["markspot-ticket-account-v1", mark, account]);

export const signTicketSent = (key: Buffer, mark: string) => hmac(key, ["markspot-ticket-sent-v1", mark]);

export const ticketSent = (key: Buffer | null | undefined, mark: string, sig: unknown): boolean => Boolean(key) && same(sig, signTicketSent(key!, mark));

/** An option of the folder (automatic wake-up, sending by Claude Desktop or Claude Code): it wakes sessions, so it is signed. */
export const signOption = (key: Buffer, name: string, value: unknown) => hmac(key, ["markspot-option-v1", name, value]);

export const optionSigned = (key: Buffer | null | undefined, name: string, value: unknown, sig: unknown): boolean =>
  Boolean(key) && same(sig, signOption(key!, name, value));
