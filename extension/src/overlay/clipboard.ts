// Clipboard, after a click by the person: no extension permission is requested.

import { t } from "../../../src/core/i18n.ts";

/** Copies a text. Returns an error message, or null. */
export async function copyText(text: string): Promise<string | null> {
  try {
    await navigator.clipboard.writeText(text);
    return null;
  } catch {
    // Page on http (other than localhost) or that forbids the clipboard: the old command still works.
    return copyByCommand(text) ? null : t("copy.refused");
  }
}

function copyByCommand(text: string): boolean {
  let done = false;
  const fill = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData?.setData("text/plain", text);
    done = event.clipboardData !== null;
  };
  addEventListener("copy", fill, { capture: true, once: true });
  const accepted = document.execCommand("copy");
  removeEventListener("copy", fill, true);
  return accepted && done;
}

/** Copies a PNG image. The browser only accepts it on an https page or on localhost. */
export async function copyPng(png: Blob): Promise<string | null> {
  if (!navigator.clipboard) return t("copy.imageInsecure");
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return null;
  } catch {
    return t("copy.refused");
  }
}
