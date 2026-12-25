// The steps of the "Setup" page: what each check means, and what to do.
// Pure, tested in tests/unit/setup.test.ts.

import { currentLang, t } from "./i18n.ts";
import { AGENT_NAMES, type InstallStatus } from "./protocol.ts";

/** What the service worker has checked. host is null if the local program does not answer. */
export interface SetupState {
  extensionVersion: string;
  host: { version: string; status: InstallStatus | null } | null;
  /** Message from the browser when the local program does not answer. */
  hostError: string | null;
  /** The address of the other computer that receives the notes; null: this computer. */
  remote: string | null;
  /** Shortcut assigned by the browser; "" if there is none. */
  shortcut: string;
}

export type StepState = "ok" | "missing" | "wait" | "unknown";

export interface SetupStep {
  id: "extension" | "host" | "version" | "notes" | "claude" | "session" | "shortcut";
  state: StepState;
  title: string;
  detail: string;
  command?: string;
  /** Opens the browser's shortcuts: a chrome:// page does not open from a link. */
  openShortcuts?: boolean;
}

/** The install step that waits for a browser on the computer of the local program. */
export const BROWSER_STEP = "extension in the browser";

/** PowerShell 5.1, the one in Windows, does not know "&&". */
export const installCommand = (windows: boolean): string => `npm install -g markspot${windows ? ";" : " &&"} markspot install`;

/** The local program is recent enough if its major.minor version is at least the extension's. */
export function hostIsRecent(host: string, extension: string): boolean {
  const parse = (v: string) => v.split(/[.-]/).slice(0, 2).map((n) => Number.parseInt(n, 10) || 0) as [number, number];
  const [[hostMajor, hostMinor], [major, minor]] = [parse(host), parse(extension)];
  return hostMajor > major || (hostMajor === major && hostMinor >= minor);
}

function hostCause(error: string | null): string {
  if (error && /not found/i.test(error)) return t("setup.hostNotFound");
  if (error && /forbidden/i.test(error)) return t("setup.hostForbidden");
  if (error && /exited|start/i.test(error)) return t("setup.hostExited");
  return t("setup.hostSilent", { error: error ?? "" });
}

/**
 * steps: the last full check, which is not run again at each read.
 * tested: the shortcut has just reached the service worker from this page.
 */
export function setupSteps(state: SetupState, steps: InstallStatus["steps"], windows: boolean, tested: boolean): SetupStep[] {
  const { host, extensionVersion, remote, shortcut } = state;
  // Another computer is most often a server: not the Windows form.
  const command = installCommand(windows && !remote);
  const result: SetupStep[] = [
    { id: "extension", state: "ok", title: t("setup.extension"), detail: t("setup.versionIs", { version: extensionVersion }) },
  ];
  const wait = (id: SetupStep["id"], title: string): SetupStep => ({ id, state: "wait", title, detail: t("setup.waiting") });

  if (host) result.push({ id: "host", state: "ok", title: remote ? t("setup.remoteHost", { address: remote }) : t("setup.host"), detail: t("setup.versionIs", { version: host.version }) });
  else if (remote) {
    result.push({ id: "host", state: "missing", title: t("setup.remoteMissing", { address: remote }), detail: t("setup.remoteLost"), command: "markspot link" });
  } else result.push({ id: "host", state: "missing", title: t("setup.hostMissing"), detail: hostCause(state.hostError), command });

  const recent = host !== null && hostIsRecent(host.version, extensionVersion);
  if (!host) result.push(wait("version", t("setup.version")));
  else if (recent) result.push({ id: "version", state: "ok", title: t("setup.version"), detail: t("setup.versionOk") });
  else {
    result.push({
      id: "version",
      state: "missing",
      title: t("setup.versionOld"),
      detail: t("setup.versionOldDetail", { host: host.version, extension: extensionVersion }),
      command: command.replace("-g markspot", "-g markspot@latest"),
    });
  }

  const status = host?.status ?? null;
  // Up to date but no reply in time: most often a frozen network share, not an update to do.
  if (!status && recent) result.push({ id: "notes", state: "missing", title: t("setup.notesSilent"), detail: t("setup.notesCause"), command: "markspot doctor" });
  else if (!status) result.push(wait("notes", t("setup.notes")));
  else if (status.notesWritable) result.push({ id: "notes", state: "ok", title: t("setup.notes"), detail: t("setup.notesOk") });
  else result.push({ id: "notes", state: "missing", title: t("setup.notesMissing"), detail: t("setup.notesCause"), command: "markspot doctor" });

  const agents = (status?.agents ?? ["claude-code" as const]).map((agent) => AGENT_NAMES[agent]);
  const oneOf = { agents: new Intl.ListFormat(currentLang(), { type: "disjunction" }).format(agents) };
  const connected = status?.agents ? t("setup.agents", { agents: agents.join(", ") }) : t("setup.claude");
  // Another computer often has no browser: the extension that asks is connected through its link.
  const missing = steps?.filter((s) => !s.ok && !(remote && s.name === BROWSER_STEP)).map((s) => s.name) ?? [];
  if (!status) result.push(wait("claude", connected));
  else if (!steps) result.push({ id: "claude", state: "unknown", title: connected, detail: t("setup.checking") });
  else if (missing.length === 0) result.push({ id: "claude", state: "ok", title: connected, detail: t("setup.claudeOk") });
  else {
    result.push({
      id: "claude",
      state: "missing",
      title: t("setup.claudeMissing", { count: missing.length }),
      detail: t("setup.claudeCause", { steps: missing.join(" ; "), ...oneOf }),
      command: "markspot install",
    });
  }

  if (!status) result.push(wait("session", t("setup.session", oneOf)));
  else if (status.sessions > 0) result.push({ id: "session", state: "ok", title: t("setup.session", oneOf), detail: t("menu.listening", { count: status.sessions }) });
  else result.push({ id: "session", state: "missing", title: t("setup.sessionMissing", oneOf), detail: t("setup.sessionCause", oneOf), command: t("setup.sessionPhrase") });

  if (!shortcut) {
    result.push({ id: "shortcut", state: "missing", title: t("setup.shortcutMissing"), detail: t("setup.shortcutCause"), openShortcuts: true });
  } else if (tested) result.push({ id: "shortcut", state: "ok", title: t("setup.shortcut", { shortcut }), detail: t("setup.shortcutOk") });
  else result.push({ id: "shortcut", state: "unknown", title: t("setup.shortcut", { shortcut }), detail: t("setup.shortcutTry", { shortcut }), openShortcuts: true });
  return result;
}
