// Le champ de commentaire, dans une iframe d'origine chrome-extension:// : la page ne reçoit aucun
// événement de saisie, même par un écouteur en capture sur window.
// L'iframe ouvre un port direct vers l'overlay de son onglet, nommé par le jeton de l'adresse.
// Jamais de postMessage : la page pourrait le lire et l'imiter. Une page peut charger cette iframe
// elle-même, mais sans le jeton l'overlay ne répond pas et rien ne s'affiche.

import { COMPOSE_PORT, type ComposeEvent, type ComposeOrder } from "./messages.ts";

const field = document.getElementById("field") as HTMLTextAreaElement;

async function main(): Promise<void> {
  const token = location.hash.slice(1);
  const tab = await chrome.tabs.getCurrent();
  if (!token || tab?.id === undefined) return;
  const port = chrome.tabs.connect(tab.id, { name: COMPOSE_PORT + token, frameId: 0 });
  const send = (event: ComposeEvent) => port.postMessage(event);
  let enterSubmits = false;

  port.onMessage.addListener((order: ComposeOrder) => {
    if (order.type === "focus") return field.focus();
    enterSubmits = order.enterSubmits;
    field.value = order.value;
    field.placeholder = order.placeholder;
    field.setAttribute("aria-label", order.label);
    document.documentElement.lang = order.lang;
    field.hidden = false;
    // Le champ grandit avec le texte : l'iframe suit.
    new ResizeObserver(() => send({ type: "height", height: document.body.offsetHeight })).observe(field);
    send({ type: "ready" });
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // pas d'overlay dans l'onglet, ou overlay parti
    field.hidden = true;
  });

  field.addEventListener("input", () => send({ type: "input", value: field.value }));
  // Entrée et Échap agissent au relâchement : l'iframe se ferme alors, et la page ne voit pas la touche.
  let pressed: "submit" | "escape" | null = null;
  field.addEventListener("keydown", (e) => {
    pressed = null;
    if (e.isComposing) return;
    if (e.key === "Escape") pressed = "escape";
    else if (e.key === "Enter" && !e.shiftKey && enterSubmits) pressed = "submit";
    if (pressed) e.preventDefault();
  });
  field.addEventListener("keyup", (e) => {
    if (!pressed || (e.key !== "Enter" && e.key !== "Escape")) return;
    const type = pressed;
    pressed = null;
    send({ type });
  });
}

void main();
