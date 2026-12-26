// Export page, opened from the icon's menu. It reads the notes, creates the file and
// offers it: an automatic download, plus a link if the first one was cancelled.
// Fixed texts carry data-i18n: they are filled in the chosen language.

import { exportFileName } from "../../src/core/export.ts";
import { setLang, t, type Key } from "../../src/core/i18n.ts";
import { langOf, readLangChoice } from "./lang.ts";
import { exportAll } from "./local-store.ts";
import { ask } from "./messages.ts";

const status = document.getElementById("status");
const link = document.getElementById("download") as HTMLAnchorElement | null;

async function translatePage(): Promise<void> {
  const lang = langOf(await readLangChoice());
  setLang(lang);
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n as Key);
  }
}

async function main(): Promise<void> {
  await translatePage();
  if (!status || !link) return;
  const now = new Date();
  const threads = await ask({ type: "exportThreads" });
  if (!threads.ok) throw new Error(threads.error);
  const file = await exportAll(now, threads.type === "notes" ? threads.notes : []);
  const count = file.annotations.length;
  if (count === 0) {
    const state = await ask({ type: "status" });
    status.textContent = t(state.ok && state.type === "status" && state.connected ? "export.alreadyThere" : "export.nothing");
    return;
  }
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  link.href = URL.createObjectURL(blob);
  link.download = exportFileName(now);
  link.textContent = t("export.download", { file: link.download });
  link.hidden = false;
  status.textContent = t("export.ready", { count, size: Math.round(blob.size / 1024) });
  link.click();
}

main().catch((error: Error) => {
  if (status) status.textContent = t("common.exportFailed", { error: error.message });
});
