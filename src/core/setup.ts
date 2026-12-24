// Les étapes de la page « Installation » : ce que chaque vérification veut dire, et quoi faire.
// Pur, testé dans tests/unit/setup.test.ts.

import { t } from "./i18n.ts";
import type { InstallStatus } from "./protocol.ts";

/** Ce que le service worker a vérifié. host est null si le programme local ne répond pas. */
export interface SetupState {
  extensionVersion: string;
  host: { version: string; status: InstallStatus | null } | null;
  /** Message du navigateur quand le programme local ne répond pas. */
  hostError: string | null;
  /** L'adresse de l'autre ordinateur qui reçoit les notes ; null : ce poste. */
  remote: string | null;
  /** Raccourci attribué par le navigateur ; "" s'il n'y en a pas. */
  shortcut: string;
}

export type StepState = "ok" | "missing" | "wait" | "unknown";

export interface SetupStep {
  id: "extension" | "host" | "version" | "notes" | "claude" | "session" | "shortcut";
  state: StepState;
  title: string;
  detail: string;
  command?: string;
  /** Ouvre les raccourcis du navigateur : une page chrome:// ne s'ouvre pas par un lien. */
  openShortcuts?: boolean;
}

/** PowerShell 5.1, celui de Windows, ne connaît pas « && ». */
export const installCommand = (windows: boolean): string => `npm install -g markspot${windows ? ";" : " &&"} markspot install`;

/** Le programme local suit l'extension s'il a au moins sa version, au deuxième nombre près. */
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
 * steps : le dernier contrôle complet, qui n'est pas refait à chaque lecture.
 * tested : le raccourci vient d'arriver au service worker depuis cette page.
 */
export function setupSteps(state: SetupState, steps: InstallStatus["steps"], windows: boolean, tested: boolean): SetupStep[] {
  const { host, extensionVersion, remote, shortcut } = state;
  // Un autre ordinateur est le plus souvent un serveur : pas la forme de Windows.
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
  // À jour mais sans réponse à temps : le plus souvent un partage réseau figé, pas une mise à jour à faire.
  if (!status && recent) result.push({ id: "notes", state: "missing", title: t("setup.notesSilent"), detail: t("setup.notesCause"), command: "markspot doctor" });
  else if (!status) result.push(wait("notes", t("setup.notes")));
  else if (status.notesWritable) result.push({ id: "notes", state: "ok", title: t("setup.notes"), detail: t("setup.notesOk") });
  else result.push({ id: "notes", state: "missing", title: t("setup.notesMissing"), detail: t("setup.notesCause"), command: "markspot doctor" });

  const missing = steps?.filter((s) => !s.ok).map((s) => s.name) ?? [];
  if (!status) result.push(wait("claude", t("setup.claude")));
  else if (!steps) result.push({ id: "claude", state: "unknown", title: t("setup.claude"), detail: t("setup.checking") });
  else if (missing.length === 0) result.push({ id: "claude", state: "ok", title: t("setup.claude"), detail: t("setup.claudeOk") });
  else {
    result.push({
      id: "claude",
      state: "missing",
      title: t("setup.claudeMissing", { count: missing.length }),
      detail: t("setup.claudeCause", { steps: missing.join(" ; ") }),
      command: "markspot install",
    });
  }

  if (!status) result.push(wait("session", t("setup.session")));
  else if (status.sessions > 0) result.push({ id: "session", state: "ok", title: t("setup.session"), detail: t("menu.listening", { count: status.sessions }) });
  else result.push({ id: "session", state: "missing", title: t("setup.sessionMissing"), detail: t("setup.sessionCause"), command: t("setup.sessionPhrase") });

  if (!shortcut) {
    result.push({ id: "shortcut", state: "missing", title: t("setup.shortcutMissing"), detail: t("setup.shortcutCause"), openShortcuts: true });
  } else if (tested) result.push({ id: "shortcut", state: "ok", title: t("setup.shortcut", { shortcut }), detail: t("setup.shortcutOk") });
  else result.push({ id: "shortcut", state: "unknown", title: t("setup.shortcut", { shortcut }), detail: t("setup.shortcutTry", { shortcut }), openShortcuts: true });
  return result;
}
