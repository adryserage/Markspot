// The comment field, in an iframe with a chrome-extension:// origin: the page receives no
// typing event, even through a capture listener on window.
// The iframe opens a direct port to its tab's overlay, named by the token in the address.
// Never postMessage: the page could read it and imitate it. A page can load this iframe
// itself, but without the token the overlay does not answer and nothing shows.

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
    // The field grows with the text: the iframe follows.
    new ResizeObserver(() => send({ type: "height", height: document.body.offsetHeight })).observe(field);
    send({ type: "ready" });
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // no overlay in the tab, or overlay gone
    field.hidden = true;
  });

  field.addEventListener("input", () => send({ type: "input", value: field.value }));
  // Enter and Escape act on release: the iframe closes then, and the page does not see the key.
  let pressed: "submit" | "escape" | null = null;
  field.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") pressed = "escape";
    else if (e.key === "Enter" && !e.shiftKey && enterSubmits) pressed = "submit";
    else return;
    e.preventDefault();
  });
  field.addEventListener("keyup", (e) => {
    if (!pressed || (e.key !== "Enter" && e.key !== "Escape")) return;
    const type = pressed;
    pressed = null;
    send({ type });
  });
}

void main();
