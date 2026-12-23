// Le champ de commentaire vu de l'overlay : une iframe de l'extension (compose-frame.ts), ou un champ
// ordinaire avec un avertissement quand la page empêche l'iframe de marcher (CSP sandbox, par exemple).

import { currentLang, t } from "../../../src/core/i18n.ts";
import { COMPOSE_PORT, type ComposeEvent, type ComposeOrder } from "../messages.ts";

/** L'iframe chargée (ou refusée par la page) a ce délai pour ouvrir son port. */
const AFTER_LOAD_MS = 1000;
/** Et ce délai en tout, si la page empêche même la fin du chargement. */
const MAX_WAIT_MS = 4000;

/** Cette page a déjà refusé l'iframe : les champs suivants s'ouvrent sans attendre. */
let blocked = false;

export interface CommentFieldOptions {
  value: string;
  label: string;
  placeholder?: string;
  /** Entrée enregistre ; sans lui, Entrée va à la ligne. */
  onEnter?: () => void;
  onEscape: () => void;
}

function newToken(): string {
  // Pas crypto.randomUUID : il manque sur une page http.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class CommentField {
  readonly element = document.createElement("div");
  /** Résolue quand on peut écrire. L'élément doit être dans la page : l'iframe ne charge qu'alors. */
  readonly ready: Promise<void>;
  readonly #options: CommentFieldOptions;
  readonly #frame = document.createElement("iframe");
  #markReady!: () => void;
  #value: string;
  #port: chrome.runtime.Port | null = null;
  #plain: HTMLTextAreaElement | null = null;
  #timers: Array<ReturnType<typeof setTimeout>> = [];

  constructor(options: CommentFieldOptions) {
    this.#options = options;
    this.#value = options.value;
    this.element.className = "comment-field";
    this.ready = new Promise((resolve) => (this.#markReady = resolve));
    if (blocked) {
      this.#usePlainField();
      return;
    }
    const token = newToken();
    const onConnect = (port: chrome.runtime.Port) => {
      if (!port.name.startsWith(COMPOSE_PORT)) return;
      // Le jeton ne sert qu'une fois : le premier port le prend. Un port inconnu reste sans réponse.
      if (port.name !== COMPOSE_PORT + token) return;
      chrome.runtime.onConnect.removeListener(onConnect);
      this.#attach(port);
    };
    chrome.runtime.onConnect.addListener(onConnect);
    const giveUp = (remember: boolean) => {
      chrome.runtime.onConnect.removeListener(onConnect);
      if (!this.element.isConnected) return this.#settle();
      blocked = remember;
      this.#usePlainField();
    };
    this.#timers.push(setTimeout(() => giveUp(false), MAX_WAIT_MS));
    this.#frame.addEventListener("load", () => {
      if (!this.#port) this.#timers.push(setTimeout(() => giveUp(true), AFTER_LOAD_MS));
    }, { once: true });
    this.#frame.className = "comment-frame";
    this.#frame.title = options.label;
    this.#frame.style.visibility = "hidden"; // rien à montrer avant que l'iframe ait prouvé son jeton
    this.#frame.src = `${chrome.runtime.getURL("dist/compose-frame.html")}#${token}`;
    this.element.append(this.#frame);
  }

  get value(): string {
    return this.#plain ? this.#plain.value : this.#value;
  }

  focus(): void {
    if (this.#plain) return this.#plain.focus();
    this.#frame.focus();
    this.#order({ type: "focus" });
  }

  #order(order: ComposeOrder): void {
    this.#port?.postMessage(order);
  }

  #settle(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    this.#markReady();
  }

  #attach(port: chrome.runtime.Port): void {
    this.#port = port;
    port.onMessage.addListener((event: ComposeEvent) => {
      switch (event.type) {
        case "ready":
          this.#frame.style.visibility = "";
          return this.#settle();
        case "input":
          this.#value = event.value;
          return;
        case "height":
          this.#frame.style.height = `${event.height}px`;
          return;
        case "submit":
          return this.#options.onEnter?.();
        case "escape":
          return this.#options.onEscape();
      }
    });
    // L'iframe s'est arrêtée (page revenue de l'historique, élément déplacé) : le texte tapé reste.
    port.onDisconnect.addListener(() => {
      this.#port = null;
      if (this.element.isConnected) this.#usePlainField();
      else this.#settle();
    });
    const { value, label, placeholder = "", onEnter } = this.#options;
    this.#order({ type: "init", value, label, placeholder, enterSubmits: onEnter !== undefined, lang: currentLang() });
  }

  /** Le champ d'avant : la page peut voir la saisie, on le dit. */
  #usePlainField(): void {
    if (this.#plain) return;
    const { label, placeholder = "", onEnter } = this.#options;
    const field = document.createElement("textarea");
    field.className = "comment";
    field.value = this.#value;
    field.placeholder = placeholder;
    field.rows = 3;
    field.maxLength = 4000;
    field.setAttribute("aria-label", label);
    field.addEventListener("keydown", (e) => {
      if (!onEnter || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      onEnter();
    });
    const warning = document.createElement("p");
    warning.className = "hint warning";
    warning.setAttribute("role", "status");
    warning.textContent = t("overlay.fieldExposed");
    const hadFocus = this.#frame.matches(":focus");
    this.#plain = field;
    this.element.replaceChildren(field, warning);
    if (hadFocus) field.focus();
    this.#settle();
  }
}
