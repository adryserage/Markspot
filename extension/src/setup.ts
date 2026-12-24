// Page « Installation » : ouverte une fois après l'ajout de l'extension, et par le menu de l'icône.
// Elle relit chaque état toutes les 2 secondes tant qu'elle est visible. Le contrôle complet du
// programme local est lent : à l'ouverture, au bouton, au retour sur la page, et de loin en loin
// tant qu'une étape manque.

import { setLang, t, type Key } from "../../src/core/i18n.ts";
import type { InstallStatus } from "../../src/core/protocol.ts";
import { setupSteps, type SetupState, type SetupStep, type StepState } from "../../src/core/setup.ts";
import { LANG_KEY, langOf, readLangChoice } from "./lang.ts";
import { ask, type ShortcutPush } from "./messages.ts";

const POLL_MS = 2_000;
const FULL_RETRY_MS = 15_000;
const WINDOWS = /windows/i.test(navigator.userAgent);
const MARK: Record<StepState, string> = { ok: "✓", missing: "!", wait: "·", unknown: "?" };

const list = document.getElementById("steps") as HTMLOListElement;
const summary = document.getElementById("summary") as HTMLParagraphElement;
const again = document.getElementById("again") as HTMLButtonElement;
const nextText = document.getElementById("next-text") as HTMLParagraphElement;

const remoteText = document.getElementById("remote-text") as HTMLParagraphElement;
const remoteForm = document.getElementById("remote-form") as HTMLFormElement;
const remoteLink = document.getElementById("remote-link") as HTMLInputElement;
const remoteError = document.getElementById("remote-error") as HTMLParagraphElement;
const remoteStop = document.getElementById("remote-stop") as HTMLButtonElement;

let last: SetupState | null = null;
let steps: InstallStatus["steps"] = null;
let lastFull = 0;
let tested = false;
let busy = false;
/** Un contrôle complet demandé pendant une autre lecture : fait juste après. */
let fullAsked = false;
/** Ce que montre chaque ligne : une ligne inchangée n'est pas refaite, et garde le focus. */
const shown = new Map<string, string>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function copyButton(command: string): HTMLButtonElement {
  const button = el("button", "", t("menu.copy"));
  button.type = "button";
  button.setAttribute("aria-label", t("setup.copyCommand", { command }));
  button.addEventListener("click", () => {
    void navigator.clipboard.writeText(command).then(
      () => (button.textContent = t("menu.copied")),
      () => (button.textContent = t("menu.selectCommand")),
    );
  });
  return button;
}

function row(step: SetupStep): HTMLLIElement {
  const item = el("li", `step ${step.state}`);
  item.dataset.step = step.id;
  const mark = el("span", "mark", MARK[step.state]);
  mark.setAttribute("aria-hidden", "true");
  const body = el("div", "body");
  const title = el("p", "title");
  title.append(el("span", "sr", `${t(`setup.state.${step.state}`)} `), step.title);
  body.append(title, el("p", "detail", step.detail));
  if (step.command) {
    const command = el("div", "command");
    command.append(el("code", "", step.command), copyButton(step.command));
    body.append(command);
  }
  if (step.openShortcuts) {
    const open = el("button", "", t("setup.openShortcuts"));
    open.type = "button";
    open.addEventListener("click", () => void chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
    const actions = el("div", "command");
    actions.append(open);
    body.append(actions);
  }
  item.append(mark, body);
  return item;
}

function render(): void {
  if (!last) return;
  const wanted = setupSteps(last, steps, WINDOWS, tested);
  wanted.forEach((step, i) => {
    const model = JSON.stringify(step);
    if (shown.get(step.id) === model) return;
    shown.set(step.id, model);
    const old = list.children[i];
    if (old) old.replaceWith(row(step));
    else list.append(row(step));
  });
  const left = wanted.filter((s) => s.state === "missing").length;
  const checking = wanted.some((s) => s.id === "claude" && s.state === "unknown");
  const text = left > 0 ? t("setup.left", { count: left }) : checking ? t("setup.checking") : t("setup.ready");
  if (summary.textContent !== text) summary.textContent = text;
  const { remote } = last;
  remoteText.textContent = remote ? t("setup.remoteOn", { address: remote }) : t("setup.remoteHelp");
  const focused = document.activeElement;
  remoteStop.hidden = remote === null;
  // Relié et joignable : plus rien à coller. Lien perdu : le champ revient pour le nouveau.
  remoteForm.hidden = remote !== null && last.host !== null;
  // Ce qui avait le focus disparaît : le clavier passe à ce qui le remplace.
  if (remoteForm.hidden && remoteForm.contains(focused)) remoteStop.focus();
  if (remoteStop.hidden && focused === remoteStop) remoteLink.focus();
  // Sans programme local, l'extension sert déjà : la première note se copie.
  nextText.textContent = t(last.host ? "setup.nextWithHost" : "setup.nextWithoutHost", { shortcut: last.shortcut || t("setup.icon") });
}

async function refresh(full: boolean): Promise<void> {
  if (busy) {
    fullAsked ||= full;
    return;
  }
  busy = true;
  again.disabled = full;
  try {
    const reply = await ask({ type: "setup", full: false });
    if (!reply.ok || reply.type !== "setup") return;
    const appeared = !last?.host && reply.state.host !== null;
    last = reply.state;
    if (!last.host) steps = null;
    render();
    const failing = steps === null || steps.some((s) => !s.ok);
    if (last.host?.status && (full || appeared || (failing && Date.now() - lastFull > FULL_RETRY_MS))) {
      lastFull = Date.now();
      const checked = await ask({ type: "setup", full: true });
      // Sans réponse à temps, on garde la lecture rapide : le programme n'est pas trop ancien pour autant.
      if (checked.ok && checked.type === "setup" && checked.state.host?.status) {
        last = checked.state;
        steps = checked.state.host.status.steps;
        render();
      }
    }
  } finally {
    busy = false;
    again.disabled = false;
  }
  if (fullAsked) {
    fullAsked = false;
    await refresh(true);
  }
}

async function translate(): Promise<void> {
  const lang = langOf(await readLangChoice());
  setLang(lang);
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(node.dataset.i18n as Key);
  shown.clear();
  list.replaceChildren();
  render();
}

chrome.runtime.onMessage.addListener((message: ShortcutPush) => {
  if (message.type !== "shortcut") return;
  tested = true;
  render();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[LANG_KEY]) void translate();
});
let changing = false;
/** Change l'ordinateur qui reçoit les notes, puis relit tout : les étapes décrivent alors le nouveau. */
async function changeRemote(request: { type: "connectRemote"; link: string } | { type: "disconnectRemote" }): Promise<void> {
  // Pas de bouton désactivé : il perdrait le focus.
  if (changing) return;
  changing = true;
  remoteError.textContent = "";
  const reply = await ask(request);
  changing = false;
  if (!reply.ok) {
    remoteError.textContent = reply.error;
    remoteLink.focus();
    return;
  }
  remoteLink.value = "";
  steps = null;
  await refresh(true);
}
remoteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void changeRemote({ type: "connectRemote", link: remoteLink.value });
});
remoteStop.addEventListener("click", () => void changeRemote({ type: "disconnectRemote" }));
again.addEventListener("click", () => void refresh(true));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh(true);
});

await translate();
await refresh(true);
setInterval(() => {
  if (!document.hidden) void refresh(false);
}, POLL_MS);
