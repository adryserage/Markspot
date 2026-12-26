// "Setup" page: opened once after the extension is added, and from the icon's menu.
// It reads each state again every 2 seconds while it is visible. The local program's full
// check is slow: on opening, on the button, on coming back to the page, and now and then
// while a step is missing.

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
/** A full check requested during another read: done right after. */
let fullAsked = false;
/** What each row shows: an unchanged row is not rebuilt, and keeps the focus. */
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
  // Linked and reachable: nothing left to paste. Link lost: the field comes back for the new one.
  remoteForm.hidden = remote !== null && last.host !== null;
  // What had the focus disappears: the keyboard moves to what replaces it.
  if (remoteForm.hidden && remoteForm.contains(focused)) remoteStop.focus();
  if (remoteStop.hidden && focused === remoteStop) remoteLink.focus();
  // Without the local program, the extension is already useful: the first note can be copied.
  nextText.textContent = t(last.host ? "setup.nextWithHost" : "setup.nextWithoutHost", {
    shortcut: last.shortcut || t("setup.icon"),
    button: t(last.host?.status?.agents ? "menu.sendToAgent" : "menu.sendToClaude"),
  });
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
      // Without a reply in time, we keep the quick read: that does not make the program too old.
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
/** Changes the computer that receives the notes, then reads everything again: the steps then describe the new one. */
async function changeRemote(request: { type: "connectRemote"; link: string } | { type: "disconnectRemote" }): Promise<void> {
  // No disabled button: it would lose the focus.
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
