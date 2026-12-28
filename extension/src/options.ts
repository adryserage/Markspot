// "Options" page: Chrome opens it from "Options" in the icon's menu. The language, the page errors
// and the screen sizes stay in the browser; the other options belong to the local program, which keeps them in the notes folder.

import { parseLangChoice, setLang, t, type Key } from "../../src/core/i18n.ts";
import type { WakeUp } from "../../src/core/protocol.ts";
import { LANG_KEY, langOf, readLangChoice } from "./lang.ts";
import { FROM_LOAD_KEY, readFromLoad } from "./page-events.ts";
import { parseScreenWidths } from "../../src/core/screens.ts";
import { WIDTHS_KEY, readScreenWidths } from "./screens.ts";
import { ask, type HostOption, type HostOptions } from "./messages.ts";

declare const __MARKSPOT_NATIVE__: boolean;

const POLL_MS = 2_000;
const NAMES = ["alwaysListen", "wakeUp", "desktopSend"] as const;

const saved = document.getElementById("saved") as HTMLParagraphElement;
const noHost = document.getElementById("no-host") as HTMLElement;
const oldHost = document.getElementById("old-host") as HTMLElement;
const inputs = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];

/** Changes sent and not answered yet: until then, a periodic read would show the old value. */
let sending = 0;

function show(options: HostOptions): void {
  for (const name of NAMES) {
    const value = options[name];
    document.getElementById(name)!.hidden = value === null;
    for (const input of inputs(name)) input.checked = input.type === "radio" ? input.value === value : value === true;
  }
  // The local program answers, but is older than this extension.
  oldHost.hidden = options.alwaysListen !== null || NAMES.every((name) => options[name] === null);
  noHost.hidden = !__MARKSPOT_NATIVE__ || NAMES.some((name) => options[name] !== null);
}

async function refresh(): Promise<void> {
  if (sending > 0) return;
  const reply = await ask({ type: "options" });
  if (sending === 0 && reply.ok && reply.type === "options") show(reply.options);
}

async function change(option: HostOption): Promise<void> {
  sending++;
  saved.textContent = "";
  const reply = await ask({ type: "setOption", option });
  sending--;
  const kept = reply.ok && reply.type === "options" && reply.options[option.name] === option.value;
  saved.textContent = t(kept ? "options.saved" : "options.notSaved");
  if (reply.ok && reply.type === "options" && sending === 0) show(reply.options);
}

async function translate(): Promise<void> {
  const choice = await readLangChoice();
  const lang = langOf(choice);
  setLang(lang);
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(node.dataset.i18n as Key);
  for (const input of inputs("lang")) input.checked = input.value === choice;
}

async function showFromLoad(): Promise<void> {
  const on = await readFromLoad();
  for (const input of inputs("eventsFromLoad")) input.checked = on;
}

async function showWidths(): Promise<void> {
  const text = (await readScreenWidths()).join(", ");
  for (const input of inputs("screenWidths")) {
    input.value = text;
    input.removeAttribute("aria-invalid");
  }
}

/** Widths that are not valid stay in the field, to be corrected, and are not kept. */
async function changeWidths(input: HTMLInputElement): Promise<void> {
  const widths = parseScreenWidths(input.value);
  if (!widths) {
    input.setAttribute("aria-invalid", "true");
    saved.textContent = t("options.screensInvalid");
    return;
  }
  await chrome.storage.local.set({ [WIDTHS_KEY]: widths.join(", ") });
  await showWidths(); // the same widths as before do not wake up onChanged
  saved.textContent = t("options.saved");
}

document.addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.name === "lang") {
    // The worker and the open pages follow the storage.
    void chrome.storage.local.set({ [LANG_KEY]: parseLangChoice(input.value) });
  } else if (input.name === "eventsFromLoad") void chrome.storage.local.set({ [FROM_LOAD_KEY]: input.checked });
  else if (input.name === "screenWidths") void changeWidths(input);
  else if (input.name === "wakeUp") void change({ name: "wakeUp", value: input.value as WakeUp });
  else void change({ name: input.name as "alwaysListen" | "desktopSend", value: input.checked });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(changes[LANG_KEY] || changes[FROM_LOAD_KEY])) return;
  void Promise.all([translate(), showFromLoad()]).then(() => (saved.textContent = t("options.saved")));
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});

await Promise.all([translate(), showFromLoad(), showWidths()]);
await refresh();
setInterval(() => {
  if (!document.hidden) void refresh();
}, POLL_MS);
