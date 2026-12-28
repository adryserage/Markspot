// What this computer was told about tickets, next to the key and never in the notes folder: the sites whose notes
// follow their ticket, and whether a Linear key is in the system's keychain. One file for each: two browsers and a
// terminal can change them at the same time, because nobody writes again what another one just changed.

import { access, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { TicketSiteSchema } from "../core/schema.ts";
import { sha256 } from "../store/integrity.ts";
import { DIR_MODE, replaceJson } from "../store/store.ts";
import type { Keychain } from "./keychain.ts";

const sitesOf = (dir: string) => join(dir, "sites");
const fileOf = (dir: string, origin: string) => join(sitesOf(dir), `${sha256(Buffer.from(origin))}.json`);

/** When this site was turned on. undefined: it is off, as with a file that is absent, unreadable or of another shape. */
export async function siteSince(dir: string, origin: string): Promise<string | undefined> {
  try {
    const site = TicketSiteSchema.parse(JSON.parse(await readFile(fileOf(dir, origin), "utf8")));
    return site.origin === origin ? site.at : undefined;
  } catch {
    return undefined;
  }
}

/** Turned on again, a site keeps its first date. */
export async function setSite(dir: string, origin: string, at: string | null): Promise<void> {
  if (at === null) return rm(fileOf(dir, origin), { force: true });
  if (await siteSince(dir, origin)) return;
  await mkdir(sitesOf(dir), { recursive: true, mode: DIR_MODE });
  await replaceJson(fileOf(dir, origin), { schemaVersion: 1, origin, at });
}

export const anySite = (dir: string): Promise<boolean> => readdir(sitesOf(dir)).then((names) => names.length > 0, () => false);

// ---------------------------------------------------------- Linear key

const markOf = (dir: string) => join(dir, "linear-key.json");
const markKey = async (dir: string) => {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await replaceJson(markOf(dir), { schemaVersion: 1 });
};

/** Did `markspot linear login` put a key in the keychain from here? Without a sure no, uninstall looks there. */
export const linearKeyKept = (dir: string): Promise<boolean> => access(markOf(dir)).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT");

/** Noted before and after: a logout at the same time cannot leave a key that nothing remembers. */
export async function keepLinearKey(dir: string, keychain: Keychain, key: string): Promise<void> {
  await keychain.get(); // a keychain that does not answer: nothing to put there, nothing to note
  await markKey(dir);
  await keychain.set(key);
  await markKey(dir);
}

/** Throws, and still remembers the key, unless the keychain confirms that it is gone. */
export async function forgetLinearKey(dir: string, keychain: Keychain): Promise<void> {
  await keychain.remove();
  await rm(markOf(dir), { force: true });
  // Another terminal logged in meanwhile.
  if ((await keychain.get().catch(() => "unknown")) !== null) {
    await markKey(dir);
    throw new Error("the keychain of this system still holds a Linear key: another login ran at the same time, or it no longer answers");
  }
}
