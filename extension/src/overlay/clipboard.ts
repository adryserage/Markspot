// Presse-papiers, après un clic de la personne : aucune permission de l'extension n'est demandée.

import { t } from "../../../src/core/i18n.ts";

/** Copie un texte. Rend un message d'erreur, ou null. */
export async function copyText(text: string): Promise<string | null> {
  try {
    await navigator.clipboard.writeText(text);
    return null;
  } catch {
    // Page en http (hors localhost) ou qui interdit le presse-papiers : l'ancienne commande marche encore.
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

/** Copie une image PNG. Le navigateur ne l'accepte que sur une page en https ou sur localhost. */
export async function copyPng(png: Blob): Promise<string | null> {
  if (!navigator.clipboard) return t("copy.imageInsecure");
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return null;
  } catch {
    return t("copy.refused");
  }
}
