// Envois « Envoyer à Claude » et sessions qui écoutent, dans le dossier des notes.
//
//   <dataDir>/.dispatch/<id>.json              envoi écrit par l'hôte (fichier temporaire puis rename)
//   <dataDir>/.dispatch/.claimed/<id>-<l>.json  envoi réclamé par l'écoute <l> (rename exclusif)
//   <dataDir>/.listeners/<l>.json              battement d'une écoute, réécrit toutes les 10 s
//
// Le rename d'un envoi vers un nom unique ne réussit que pour une écoute : l'autre reçoit
// ENOENT. Les âges se mesurent contre l'horloge du système de fichiers (mtime d'un fichier
// qu'on vient d'écrire) : deux postes sur un partage n'ont pas la même heure.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ulid } from "ulid";
import { isUsersOwn, underUrl, type AnnotationId, type Thread } from "../core/model.ts";
import type { PublicListener } from "../core/protocol.ts";
import { PROJECT_DIR } from "../core/schema.ts";
import { DIR_MODE, FILE_MODE, renameRetry, type ThreadReader } from "./store.ts";

export interface Dispatch {
  id: string;
  ids: AnnotationId[];
  /** Adresse de la page d'où l'envoi est parti. */
  url: string;
  at: string;
  /** Nom du projet visé : seules les écoutes de ce nom le prennent. Absent dans les anciens envois. */
  to?: string;
  /** Poste visé, avec to : seule l'écoute de ce nom sur ce poste le prend. */
  toHost?: string;
  /** Dossier visé, quand l'écoute choisie a donné le sien : un autre projet de même nom ne le prend pas. */
  toDir?: string;
  /** commentHash du commentaire de chaque note, dans l'ordre de ids. */
  hashes: string[];
  /** HMAC-SHA256 de l'envoi par la clé du poste (signPayload). */
  sig: string;
}

// ------------------------------------------------------------------- signature des envois
//
// Le dossier des notes peut être un partage réseau : toute personne qui y écrit pourrait y
// déposer un envoi et réveiller une session Claude. Seul un envoi signé par la clé des postes
// du propriétaire (gardée hors du dossier des notes) est pris.

export const KEY_BYTES = 32;

/** Ce qu'il faut pour prendre un envoi : la clé, et la liste locale des envois déjà transmis. */
export interface DispatchAuth {
  key: Buffer;
  /** Dossier local, à côté de la clé : un envoi transmis recopié plus tard n'est jamais repris. */
  consumedDir: string;
}

/** Au-delà, un envoi signé est trop vieux (ou daté dans le futur) : une copie rejouée est refusée. */
const MAX_DISPATCH_AGE_MS = 25 * 60 * 60 * 1000;

/** Le double de la fenêtre de date : les horloges des deux postes peuvent différer. */
const CONSUMED_KEEP_MS = 2 * MAX_DISPATCH_AGE_MS;

/** Un fichier vide par envoi transmis, dans un dossier local : aucune écriture partagée à perdre. */
async function isConsumed(dir: string, id: string): Promise<boolean> {
  try {
    const at = (await stat(join(dir, id))).mtimeMs;
    return Date.now() - at < CONSUMED_KEEP_MS;
  } catch {
    return false;
  }
}

async function markConsumed(dir: string, id: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await writeFile(join(dir, id), "", { mode: FILE_MODE });
}

/** Retire les marques de plus de 25 heures : la date signée d'un tel envoi le refuse déjà. */
async function pruneConsumed(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = join(dir, name);
    try {
      if (Date.now() - (await stat(file)).mtimeMs > CONSUMED_KEEP_MS) await rm(file, { force: true });
    } catch {
      // déjà retirée
    }
  }
}

/** La clé lue dans son fichier (base64), ou null si elle manque ou n'a pas la bonne taille. */
export async function readDispatchKey(file: string): Promise<Buffer | null> {
  try {
    const key = Buffer.from((await readFile(file, "utf8")).trim(), "base64");
    return key.length === KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

export const newDispatchKey = () => randomBytes(KEY_BYTES).toString("base64");

export const commentHash = (comment: string) => createHash("sha256").update(comment, "utf8").digest("hex");

/** Les champs signés, dans un ordre fixe, tels qu'ils sont écrits dans le fichier. */
export function signPayload(key: Buffer, d: { id: string; ids: string[]; url: string; at: string; to?: string; toHost?: string; toDir?: string; hashes: string[] }): string {
  // toDir seulement s'il est là : un poste resté à une version sans dossier vérifie encore les autres envois.
  const payload = JSON.stringify([
    "markspot-dispatch-v1", d.id, d.ids, d.url, d.at, d.to ?? null, d.toHost ?? null, d.hashes,
    ...(d.toDir === undefined ? [] : [d.toDir]),
  ]);
  return createHmac("sha256", key).update(payload, "utf8").digest("base64url");
}

function signedBy(key: Buffer, raw: Partial<Dispatch>): boolean {
  if (typeof raw.sig !== "string" || !Array.isArray(raw.hashes) || !raw.hashes.every((h) => typeof h === "string")) return false;
  const expected = Buffer.from(signPayload(key, raw as Dispatch));
  const given = Buffer.from(raw.sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Crée le dossier en 0700, et resserre un dossier créé avant en 0755 (sauf sous Windows). */
async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (process.platform !== "win32") await chmod(dir, DIR_MODE).catch(() => undefined);
}

export interface Listener {
  id: string;
  /** Nom du projet de la session (par défaut le nom de son dossier). */
  name: string;
  /** Préfixe d'adresse écouté ; vide = toutes les pages. */
  urlPrefix: string;
  startedAt: string;
  pid: number;
  host: string;
  /** Dossier de la session : reste dans le battement, jamais rendu à la page. */
  cwd?: string;
  /** Voir projectOf. Absents pour une écoute d'une version plus ancienne. */
  dir?: string;
  parent?: string;
  /** La session a été lancée avec --dangerously-skip-permissions. */
  bypass?: boolean;
}

export type { PublicListener };

export const NAME_MAX = 80;

/** Nom de projet affichable : sans caractère de contrôle, borné. */
export function cleanName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_MAX);
}

/**
 * Le dossier du projet d'une écoute : le plus proche dossier qui porte ce nom en remontant depuis cwd
 * (markspot listen peut partir d'un sous-dossier), sinon cwd. dir distingue deux projets de même nom
 * sans donner leur chemin à la page ; parent est le nom affiché pour les reconnaître.
 */
export function projectOf(name: string, cwd: string): { cwd: string; dir: string; parent: string } {
  let root = cwd;
  while (cleanName(basename(root)) !== name && dirname(root) !== root) root = dirname(root);
  if (cleanName(basename(root)) !== name) root = cwd;
  const dir = createHash("sha256").update(root, "utf8").digest("hex").slice(0, 12);
  return { cwd, dir, parent: cleanName(basename(dirname(root))) };
}

const LISTENER_ALIVE_MS = 30_000;
const UNCLAIMED_MAX_MS = 24 * 60 * 60 * 1000;
const CLAIMED_MAX_MS = 60 * 60 * 1000;
/** Un envoi que l'écoute choisie n'a pas pris après ce délai est ouvert à toute écoute qui correspond. */
export const GRACE_MS = 5_000;

export function dispatchPaths(dataDir: string) {
  const dispatch = join(dataDir, ".dispatch");
  return { dispatch, claimed: join(dispatch, ".claimed"), listeners: join(dataDir, ".listeners") };
}

export const matches = (prefix: string, url: string) => prefix === "" || underUrl(prefix, url);

/** L'écoute qui doit prendre un envoi : préfixe le plus long, puis la plus ancienne, puis l'identifiant. */
export function chooseListener(listeners: Listener[], url: string): Listener | undefined {
  return listeners
    .filter((l) => matches(l.urlPrefix, url))
    .sort(
      (a, b) =>
        b.urlPrefix.length - a.urlPrefix.length || a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
    )[0];
}

/** Heure du système de fichiers : mtime d'un fichier qu'on vient d'écrire. */
async function fsNow(dir: string): Promise<number> {
  await privateDir(dir);
  const probe = join(dir, `.probe-${randomBytes(4).toString("hex")}`);
  await writeFile(probe, "", { mode: FILE_MODE });
  try {
    return (await stat(probe)).mtimeMs;
  } finally {
    await unlink(probe).catch(() => undefined);
  }
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Un envoi lu sur un dossier partagé n'est pas fiable : forme, puis signature, avant tout usage. */
function asDispatch(raw: unknown, key: Buffer | null): Dispatch | null {
  const d = raw as Partial<Dispatch> | null;
  if (!d || typeof d.id !== "string" || !ULID.test(d.id) || typeof d.url !== "string") return null;
  if (!Array.isArray(d.ids) || d.ids.length === 0 || d.ids.length > 500) return null;
  if (!d.ids.every((id) => typeof id === "string" && ULID.test(id))) return null;
  if (typeof d.at !== "string" || !Array.isArray(d.hashes) || d.hashes.length !== d.ids.length) return null;
  // Vérifiée sur les champs bruts, avant toute normalisation.
  if (!key || !signedBy(key, d)) return null;
  const signedAt = Date.parse(d.at);
  if (!Number.isFinite(signedAt) || Math.abs(Date.now() - signedAt) > MAX_DISPATCH_AGE_MS) return null;
  const to = typeof d.to === "string" && d.to !== "" ? cleanName(d.to) : undefined;
  const toHost = to && typeof d.toHost === "string" && d.toHost !== "" ? cleanName(d.toHost) : undefined;
  if (d.toDir !== undefined && (typeof d.toDir !== "string" || !PROJECT_DIR.test(d.toDir))) return null;
  return {
    id: d.id,
    ids: d.ids,
    url: d.url,
    at: d.at,
    ...(to ? { to } : {}),
    ...(toHost ? { toHost } : {}),
    ...(d.toDir ? { toDir: d.toDir } : {}),
    hashes: d.hashes as string[],
    sig: d.sig as string,
  };
}

function asListener(raw: unknown): Listener | null {
  const l = raw as Partial<Listener> | null;
  if (!l || typeof l.id !== "string" || typeof l.startedAt !== "string") return null;
  return {
    id: l.id,
    name: typeof l.name === "string" ? cleanName(l.name) : "",
    urlPrefix: typeof l.urlPrefix === "string" ? l.urlPrefix : "",
    startedAt: l.startedAt,
    pid: typeof l.pid === "number" ? l.pid : 0,
    host: typeof l.host === "string" ? l.host.slice(0, 80) : "",
    ...(typeof l.dir === "string" && PROJECT_DIR.test(l.dir) ? { dir: l.dir } : {}),
    ...(typeof l.parent === "string" ? { parent: cleanName(l.parent) } : {}),
    ...(l.bypass === true ? { bypass: true } : {}),
  };
}

/** Envois réclamés par une écoute morte depuis plus d'une minute : remis dans la file. */
const ABANDONED_CLAIM_MS = 60_000;

async function readJsonFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Écrit un envoi entier ou rien : une écoute ne lit jamais un JSON à moitié écrit. */
export async function writeDispatch(
  dataDir: string,
  key: Buffer,
  input: { ids: AnnotationId[]; url: string; to: string; toHost?: string; toDir?: string; hashes: string[] },
): Promise<Dispatch> {
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.dispatch);
  // Les champs sont normalisés avant la signature : le lecteur vérifie exactement ce qui est écrit.
  const fields = {
    id: ulid(),
    ids: input.ids,
    url: input.url.slice(0, 2000),
    at: new Date().toISOString(),
    to: cleanName(input.to),
    ...(input.toHost ? { toHost: cleanName(input.toHost) } : {}),
    ...(input.toDir ? { toDir: input.toDir } : {}),
    hashes: input.hashes,
  };
  const dispatch: Dispatch = { ...fields, sig: signPayload(key, fields) };
  const tmp = join(paths.dispatch, `.tmp-${dispatch.id}`);
  await writeFile(tmp, JSON.stringify(dispatch), { mode: FILE_MODE });
  await renameRetry(tmp, join(paths.dispatch, `${dispatch.id}.json`));
  return dispatch;
}

export async function liveListeners(dataDir: string): Promise<Listener[]> {
  const paths = dispatchPaths(dataDir);
  const now = await fsNow(paths.listeners);
  const alive: Listener[] = [];
  for (const name of await readdir(paths.listeners).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const file = join(paths.listeners, name);
    try {
      if (now - (await stat(file)).mtimeMs > LISTENER_ALIVE_MS) continue;
    } catch {
      continue;
    }
    const listener = asListener(await readJsonFile(file));
    if (listener) alive.push(listener);
  }
  return alive;
}

export async function beat(dataDir: string, me: Listener): Promise<void> {
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.listeners);
  const tmp = join(paths.listeners, `.tmp-${me.id}`);
  await writeFile(tmp, JSON.stringify(me), { mode: FILE_MODE });
  await renameRetry(tmp, join(paths.listeners, `${me.id}.json`));
}

export async function removeBeat(dataDir: string, id: string): Promise<void> {
  await rm(join(dispatchPaths(dataDir).listeners, `${id}.json`), { force: true });
}

/**
 * Réclame le prochain envoi pour cette écoute, ou null. Seule l'écoute choisie le prend
 * pendant GRACE_MS ; ensuite, toute écoute dont le préfixe correspond.
 */
export async function claimNext(dataDir: string, me: Listener, auth: DispatchAuth | null): Promise<Dispatch | null> {
  if (!auth) return null; // sans clé, aucun envoi ne peut être vérifié
  const { key } = auth;
  await pruneConsumed(auth.consumedDir);
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.dispatch);
  await privateDir(paths.claimed);
  const now = await fsNow(paths.dispatch);
  const others = (await liveListeners(dataDir)).filter((l) => l.id !== me.id);
  // Avant la lecture de la file : une réclamation abandonnée y revient même si la file était vide.
  await requeueAbandoned(dataDir, now, new Set([me.id, ...others.map((l) => l.id)]));
  const names = (await readdir(paths.dispatch).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
  if (names.length === 0) return null;
  for (const name of names) {
    const file = join(paths.dispatch, name);
    const dispatch = asDispatch(await readJsonFile(file), key); // non signé : laissé en place, la purge le retire
    if (!dispatch || !matches(me.urlPrefix, dispatch.url)) continue;
    if (await isConsumed(auth.consumedDir, dispatch.id)) continue; // déjà transmis par ce poste : une copie rejouée
    // Déjà réclamé (l'original attend son accusé de réception) : une copie déposée à côté est ignorée.
    if ((await readdir(paths.claimed).catch(() => [] as string[])).some((n) => n.startsWith(`${dispatch.id}-`))) continue;
    // Envoi visé : seules les écoutes de ce nom, même après le délai de grâce.
    if (dispatch.to !== undefined && dispatch.to !== me.name) continue;
    if (dispatch.toHost !== undefined && dispatch.toHost !== cleanName(me.host)) continue;
    if (dispatch.toDir !== undefined && dispatch.toDir !== me.dir) continue;
    let age: number;
    try {
      age = now - (await stat(file)).mtimeMs;
    } catch {
      continue;
    }
    const group = others.filter(
      (l) =>
        (dispatch.to === undefined || l.name === dispatch.to) &&
        (dispatch.toHost === undefined || cleanName(l.host) === dispatch.toHost) &&
        (dispatch.toDir === undefined || l.dir === dispatch.toDir),
    );
    if (chooseListener([...group, me], dispatch.url)?.id !== me.id && age < GRACE_MS) continue;
    const claimed = join(paths.claimed, `${dispatch.id}-${me.id}.json`);
    try {
      await renameRetry(file, claimed);
    } catch {
      continue; // une autre écoute l'a pris (ENOENT) : on passe
    }
    // rename garde l'heure d'écriture de l'envoi : l'âge d'une réclamation part de maintenant.
    const at = new Date();
    await utimes(claimed, at, at).catch(() => undefined);
    const mine = asDispatch(await readJsonFile(claimed), key);
    if (!mine) {
      // Lecture ratée (partage coupé) : l'envoi revient dans la file plutôt que d'être perdu.
      await rename(claimed, file).catch(() => undefined);
      continue;
    }
    // Le fichier a pu être remplacé entre la lecture et le rename : seul celui qui a été vérifié passe.
    if (mine.sig !== dispatch.sig) {
      await rm(claimed, { force: true });
      continue;
    }
    // Une copie a pu être prise au même instant par une autre écoute : la plus petite garde l'envoi.
    const twins = (await readdir(paths.claimed).catch(() => [] as string[])).filter(
      (n) => n.startsWith(`${dispatch.id}-`) && n !== `${dispatch.id}-${me.id}.json`,
    );
    if (twins.some((n) => n < `${dispatch.id}-${me.id}.json`)) {
      await rm(claimed, { force: true });
      continue;
    }
    return mine;
  }
  return null;
}

/**
 * Y a-t-il un envoi en attente ou réclamé ? Lecture seule : une session qui écoute en
 * permanence ne lance claimNext (qui écrit sur le partage) que s'il y a du travail.
 */
export async function hasWork(dataDir: string): Promise<boolean> {
  return (await pendingWork(dataDir)) !== "";
}

/** Les envois en attente ou réclamés, par nom : vide s'il n'y en a pas. Lecture seule. */
export async function pendingWork(dataDir: string): Promise<string> {
  const paths = dispatchPaths(dataDir);
  const names: string[] = [];
  for (const dir of [paths.dispatch, paths.claimed]) {
    for (const n of await readdir(dir).catch(() => [] as string[])) if (n.endsWith(".json")) names.push(n);
  }
  return names.sort().join("\n");
}

/** Une écoute tuée entre la réclamation et la sortie ne doit pas perdre l'envoi. */
async function requeueAbandoned(dataDir: string, now: number, alive: Set<string>): Promise<void> {
  const paths = dispatchPaths(dataDir);
  for (const name of await readdir(paths.claimed).catch(() => [] as string[])) {
    const owner = name.slice(27, -".json".length); // après l'ULID de l'envoi et son tiret : l'écoute peut avoir des tirets
    if (!owner || alive.has(owner)) continue;
    const file = join(paths.claimed, name);
    try {
      if (now - (await stat(file)).mtimeMs < ABANDONED_CLAIM_MS) continue;
      await renameRetry(file, join(paths.dispatch, `${name.split("-")[0]}.json`));
    } catch {
      // déjà repris par une autre écoute
    }
  }
}

/**
 * Les notes d'un envoi à donner à la session : encore ouvertes, au commentaire inchangé depuis l'envoi.
 * Une session qui agit sans demander ne reçoit que celles de la personne : store.send le refuse déjà,
 * mais un envoi peut attendre qu'elle démarre.
 */
export async function notesToDeliver(store: Pick<ThreadReader, "get">, dispatch: Dispatch, me: Listener): Promise<Thread[]> {
  const open: Thread[] = [];
  for (const [i, id] of dispatch.ids.entries()) {
    const thread = await store.get(id);
    if (!thread || thread.resolution || commentHash(thread.annotation.comment) !== dispatch.hashes[i]) continue;
    if (me.bypass && !isUsersOwn(thread)) continue;
    open.push(thread);
  }
  return open;
}

/** L'envoi a été transmis à la session : il disparaît, il ne peut plus revenir dans la file. */
export async function completeClaim(dataDir: string, dispatch: Dispatch, me: Listener, auth: DispatchAuth): Promise<void> {
  await markConsumed(auth.consumedDir, dispatch.id);
  await rm(join(dispatchPaths(dataDir).claimed, `${dispatch.id}-${me.id}.json`), { force: true });
}

/** Rajeunit une réclamation encore en cours : elle ne passe pas pour abandonnée ni périmée. */
export async function touchClaim(dataDir: string, dispatch: Dispatch, me: Listener): Promise<void> {
  const at = new Date();
  await utimes(join(dispatchPaths(dataDir).claimed, `${dispatch.id}-${me.id}.json`), at, at).catch(() => undefined);
}

/** Les écoutes vivantes pour cette adresse, telles que la page peut les voir. */
export async function publicListeners(dataDir: string, url: string): Promise<PublicListener[]> {
  return (await liveListeners(dataDir))
    .filter((l) => matches(l.urlPrefix, url))
    .sort((a, b) => a.name.localeCompare(b.name) || a.startedAt.localeCompare(b.startedAt))
    .map((l) => ({
      name: l.name,
      host: l.host,
      urlPrefix: l.urlPrefix,
      since: l.startedAt,
      ...(l.dir ? { dir: l.dir } : {}),
      ...(l.parent ? { parent: l.parent } : {}),
      ...(l.bypass ? { bypass: true } : {}),
    }));
}

/** Remet un envoi réclamé dans la file (l'écoute n'a pas pu le transmettre). */
export async function releaseClaim(dataDir: string, dispatch: Dispatch, me: Listener): Promise<void> {
  const paths = dispatchPaths(dataDir);
  await rename(join(paths.claimed, `${dispatch.id}-${me.id}.json`), join(paths.dispatch, `${dispatch.id}.json`)).catch(
    () => undefined,
  );
}

/** Retire les envois jamais réclamés (24 h), les réclamés (1 h) et les battements morts. */
export async function purgeDispatch(dataDir: string): Promise<void> {
  const paths = dispatchPaths(dataDir);
  for (const [dir, maxAge] of [
    [paths.dispatch, UNCLAIMED_MAX_MS],
    [paths.claimed, CLAIMED_MAX_MS],
    [paths.listeners, LISTENER_ALIVE_MS],
  ] as const) {
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n !== ".claimed");
    if (names.length === 0) continue;
    const now = await fsNow(dir);
    for (const name of names) {
      const file = join(dir, name);
      try {
        if (now - (await stat(file)).mtimeMs > maxAge) await rm(file, { force: true });
      } catch {
        // déjà retiré par un autre processus
      }
    }
  }
}
