// The Linear key, in the keychain of the system and nowhere else: without one, there is no key.
// The key goes to these programs on their standard input: the arguments of a command can be read by any other program.

import { win32 } from "node:path";
import { findProgram, runProgram, thisComputer, type Computer, type Ran, type RunProgram } from "./program.ts";

export interface Keychain {
  /** null: the keychain confirms that it has no key. Throws if it does not answer, is locked or is absent. */
  get(): Promise<string | null>;
  /** Throws if the keychain does not give the key back. */
  set(key: string): Promise<void>;
  /** Throws unless the keychain confirms that the key is gone. */
  remove(): Promise<void>;
}

const [SERVICE, ACCOUNT] = ["com.markspot.linear", "api-key"];
const TIMEOUT_MS = 30_000; // the system may ask the person to unlock it

/** A key holds none of the characters that a keychain program would read as something else. */
export const isLinearKey = (text: string): boolean => /^[A-Za-z0-9_-]{20,200}$/.test(text);

const VAULT = "$ErrorActionPreference='Stop';[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];$v=New-Object Windows.Security.Credentials.PasswordVault;";
const NOT_FOUND = 44;
/** ERROR_NOT_FOUND (0x80070490), and no other error, is said as security says it. */
const orNotFound = (script: string) => `try{${script}}catch{$e=$_.Exception;while($e){if($e.HResult -eq -2147023728){exit ${NOT_FOUND}};$e=$e.InnerException};exit 1}`;
const ENTRY = `$v.Retrieve('${SERVICE}','${ACCOUNT}')`;

type Step = [name: string, args: string[], input?: string];
/** isNone: does the reply of `find` (or of `get`, without one) say that there is no key? */
type Steps = Record<"get" | "remove", Step> & { set(key: string): Step; find?: Step; isNone(ran: Ran): boolean };

const powershell = (script: string, input = ""): Step => ["powershell", ["-NoProfile", "-NonInteractive", "-Command", VAULT + script], input];
const STEPS: Record<Computer["platform"], Steps> = {
  darwin: {
    get: ["security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]],
    // -i reads the command itself on the standard input.
    set: (key) => ["security", ["-i"], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${key}\n`],
    remove: ["security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT]],
    isNone: ({ code }) => code === NOT_FOUND,
  },
  linux: {
    get: ["secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]],
    set: (key) => ["secret-tool", ["store", "--label=Markspot: Linear", "service", SERVICE, "account", ACCOUNT], key],
    remove: ["secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT]],
    // lookup says nothing more of a locked key than of an absent one. search lists the locked ones too.
    find: ["secret-tool", ["search", "service", SERVICE, "account", ACCOUNT]],
    isNone: ({ code, stdout, stderr }) => code === 0 && !stdout.trim() && !stderr.trim(),
  },
  win32: {
    get: powershell(orNotFound(`$c=${ENTRY};$c.RetrievePassword();[Console]::Out.Write($c.Password)`)),
    set: (key) => powershell(`$k=[Console]::In.ReadLine();$v.Add((New-Object Windows.Security.Credentials.PasswordCredential('${SERVICE}','${ACCOUNT}',$k)))`, `${key}\n`),
    remove: powershell(`$v.Remove(${ENTRY})`),
    isNone: ({ code }) => code === NOT_FOUND,
  },
};

export function systemKeychain(computer: Computer = thisComputer(), run: RunProgram = runProgram): Keychain {
  const steps = STEPS[computer.platform];
  const HELP = computer.platform === "linux" ? " (install secret-tool, from libsecret, and unlock your keyring)" : "";
  const find = (name: string): string | null => {
    // The two that come with the system are run from where the system puts them.
    if (name === "security") return "/usr/bin/security";
    if (name === "powershell") return win32.join(computer.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return findProgram(name, computer);
  };
  const start = async ([name, args, input = ""]: Step) => {
    const file = find(name);
    return file ? run(file, args, { input, env: computer.env, timeoutMs: TIMEOUT_MS }).catch(() => null) : null;
  };
  const get = async () => {
    const ran = await start(steps.get);
    const key = ran?.code === 0 ? ran.stdout.trim() : "";
    if (isLinearKey(key)) return key;
    const said = steps.find ? await start(steps.find) : ran;
    if (said && !said.timedOut && steps.isNone(said)) return null;
    throw new Error(`the keychain of this system does not answer, or is locked${HELP}`);
  };
  return {
    get,
    async set(key) {
      if (!isLinearKey(key)) throw new Error("this does not look like a Linear API key");
      await start(steps.set(key));
      // What these programs say on their output is not shown: it could hold the key. Reading it back is the proof.
      if ((await get()) !== key) throw new Error(`the keychain of this system did not keep the key${HELP}`);
    },
    async remove() {
      await start(steps.remove);
      if ((await get()) !== null) throw new Error("the keychain of this system still holds the Linear key");
    },
  };
}
