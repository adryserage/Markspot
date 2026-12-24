// Signature des notes et des options du dossier partagé, par la clé des postes de la personne.
//
// Toute personne qui écrit dans le dossier des notes peut y déposer ou changer un fichier, mais elle
// n'a pas la clé, gardée hors du dossier. Une note porte donc dans annotation.json un champ integrity :
// { sig, zone, context }, la signature de tout le reste du fichier et de l'empreinte de chaque capture.
// Les versions avant la 0.6.0 ignorent ce champ, et le perdent si elles modifient la note.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { CaptureKind } from "../core/model.ts";

type PngHashes = Partial<Record<CaptureKind, string>>;
export type Integrity = PngHashes & { sig: string };

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const hmac = (key: Buffer, parts: unknown[]) => createHmac("sha256", key).update(JSON.stringify(parts), "utf8").digest("base64url");

function same(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** La note telle qu'elle est écrite : JSON.parse garde l'ordre des champs, donc le même texte à la relecture. */
function noteSignature(key: Buffer, note: object, hashes: PngHashes): string {
  const { integrity: _integrity, ...signed } = note as { integrity?: unknown };
  return hmac(key, ["markspot-note-v1", JSON.stringify(signed), hashes.zone ?? null, hashes.context ?? null]);
}

/** note avec son champ integrity. hashes : l'empreinte de chaque capture (sha256). */
export function signNote<T extends object>(key: Buffer, note: T, hashes: PngHashes): T & { integrity: Integrity } {
  return { ...note, integrity: { ...hashes, sig: noteSignature(key, note, hashes) } };
}

/** L'empreinte signée de chaque capture, ou null : pas de clé, note non signée, changée ou recopiée sous un autre id. */
export function verifyNote(key: Buffer | null | undefined, raw: unknown, id: string): PngHashes | null {
  const note = raw as { id?: unknown; integrity?: Partial<Integrity> | null } | null;
  if (!key || typeof note !== "object" || note === null || note.id !== id) return null;
  if (typeof note.integrity !== "object" || note.integrity === null) return null;
  const { sig, zone, context } = note.integrity;
  const hashes: PngHashes = { ...(typeof zone === "string" ? { zone } : {}), ...(typeof context === "string" ? { context } : {}) };
  return same(sig, noteSignature(key, note, hashes)) ? hashes : null;
}

/** Une option du dossier (réveil automatique, envoi par Claude Desktop) : elle réveille des sessions, donc elle est signée. */
export const signOption = (key: Buffer, name: string, value: unknown) => hmac(key, ["markspot-option-v1", name, value]);

export const optionSigned = (key: Buffer | null | undefined, name: string, value: unknown, sig: unknown): boolean =>
  Boolean(key) && same(sig, signOption(key!, name, value));
