// Menu des notes, dans le coin haut droit pendant le mode annotation. « Cette page » : la liste
// des notes de la page ; « Tout le site » : celles de la même origine, groupées par page, pour
// retrouver une note dont la page n'existe plus. Dans la page, un clic va à la note, « Modifier » change le commentaire d'une note ouverte,
// et « Effacer les notes réglées » retire celles que Claude a déjà réglées.

import { t, type Key } from "../../../src/core/i18n.ts";
import type { PublicListener, SendTarget } from "../../../src/core/protocol.ts";
import { pageKeyOf } from "../../../src/core/model.ts";
import type { NoteView } from "../messages.ts";
import { CommentField } from "./comment-field.ts";

export interface MenuActions {
  goTo(note: NoteView): void;
  /** Rend un message d'erreur, ou null si c'est enregistré. */
  edit(note: NoteView, comment: string): Promise<string | null>;
  clearResolved(notes: NoteView[]): Promise<string | null>;
  clearAll(notes: NoteView[]): Promise<string | null>;
  /** Supprime cette note seule, ouverte ou réglée. */
  clearOne(note: NoteView): Promise<string | null>;
  /** Marque la note réglée (true) ou la rouvre (false). */
  setResolved(note: NoteView, resolved: boolean): Promise<string | null>;
  /** Règle ces notes ; rend celles qui ont été réglées et un message s'il en manque. */
  resolveAll(notes: NoteView[]): Promise<{ done: NoteView[]; error: string | null }>;
  openExport(): Promise<string | null>;
  /** « Envoyer à Claude » ; rend le message à afficher, et choose quand il faut choisir la session. */
  sendToClaude(notes: NoteView[]): Promise<{ text: string; error: boolean; choose?: boolean }>;
  /** Copie ces notes dans le presse-papiers ; rend le message à afficher. */
  copy(notes: NoteView[], format: "markdown" | "json"): Promise<{ text: string; error: boolean }>;
  /** Les sessions qui écoutent cette page, et le projet choisi pour ce site. */
  loadTargets(): Promise<{ listeners: PublicListener[]; chosen: SendTarget | null }>;
  setTarget(target: SendTarget | null): Promise<void>;
}

const UNDO_MS = 8000;

/**
 * Le formulaire qui modifie un commentaire, dans le menu comme dans la fiche d'une note.
 * save rend un message d'erreur, ou null : done est alors appelé.
 */
export function commentForm(
  note: NoteView,
  handlers: { save(comment: string): Promise<string | null>; done(): void; cancel(): void },
): HTMLFormElement {
  const form = el("form", "menu-edit");
  const field = new CommentField({
    value: note.annotation.comment,
    label: t("menu.commentLabel", { seq: note.annotation.seq }),
    onEscape: handlers.cancel,
  });
  const message = el("p", "hint");
  const actions = el("div", "actions");
  const cancel = el("button", "ghost", t("common.cancel"));
  cancel.type = "button";
  const save = el("button", "primary", t("common.save"));
  save.type = "submit";
  actions.append(cancel, save);
  form.append(field.element, message, actions);
  void field.ready.then(() => field.focus());
  cancel.addEventListener("click", (e) => {
    if (e.isTrusted) handlers.cancel();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const comment = field.value.trim();
    if (!comment) return field.focus();
    save.disabled = true;
    const error = await handlers.save(comment);
    save.disabled = false;
    if (error) {
      message.textContent = t("common.notSaved", { error });
      message.classList.add("error");
      return;
    }
    handlers.done();
  });
  return form;
}

export type NoteState = "pending" | "copied" | "open" | "resolved";
const STATE_KEY: Record<NoteState, Key> = { pending: "state.pending", copied: "state.copied", open: "state.open", resolved: "state.resolved" };
/** Lu à chaque rendu : la langue peut changer pendant que la page est ouverte. */
export const stateLabel = (state: NoteState): string => t(STATE_KEY[state]);
/** Une note réglée s'affiche réglée, une note copiée copiée, même si elle attend encore le programme local. */
export const stateOf = (note: NoteView): NoteState =>
  note.resolution ? "resolved" : note.copied ? "copied" : note.pending ? "pending" : "open";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Le commentaire dans la liste : 90 caractères au plus, coupé entre deux mots, avec « … ». Entier au survol. */
function menuComment(comment: string): HTMLSpanElement {
  const flat = comment.replace(/\s+/g, " ").trim();
  // Un caractère de plus : si le 91e est une espace, le 90e mot est entier et reste.
  const head = flat.slice(0, 91);
  const words = /\s/.test(head) ? head.replace(/\s+\S*$/, "") : ""; // un seul mot : coupé net à 90
  const cut = flat.length <= 90 ? flat : `${(words || flat.slice(0, 90)).trimEnd()}…`;
  const span = el("span", "menu-comment", cut);
  span.title = flat;
  return span;
}

/** Les notes par page : les pages aux notes les plus récentes d'abord. */
function byPage(notes: NoteView[]): NoteView[][] {
  const pages = new Map<string, NoteView[]>();
  for (const note of notes) {
    const key = pageKeyOf(note.annotation.page.url);
    pages.set(key, [...(pages.get(key) ?? []), note]);
  }
  const latest = (group: NoteView[]) => group.reduce((max, n) => (n.annotation.createdAt > max ? n.annotation.createdAt : max), "");
  return [...pages.values()].sort((a, b) => latest(b).localeCompare(latest(a)));
}

type View = "page" | "site";

export class NotesMenu {
  readonly element = el("div", "menu");
  readonly #toggle = el("button", "menu-toggle");
  readonly #quick = el("div", "quick");
  readonly #quickSend = el("button", "quick-button send");
  readonly #sendInPanel = el("button", "primary menu-clear");
  readonly #target = el("label", "menu-target");
  readonly #targetSelect = el("select", "menu-target-select");
  /** Rangée « Envoyer à » + « Rafraîchir » : le bouton reste hors du label du choix. */
  readonly #targetRow = el("div", "menu-target-row");
  readonly #refresh = el("button", "ghost small");
  #refreshing = false;
  #targetFocused = false;
  /** La session de chaque option, par sa position : aucune option réelle ne vaut "" comme le choix vide. */
  #targetOptions: SendTarget[] = [];
  #canSend = true;
  /** À la place de « Envoyer à Claude » dans les boutons express quand le programme local manque. */
  readonly #quickCopy = el("button", "quick-button send");
  readonly #copyRow = el("div", "menu-copy-row");
  readonly #copyAll = el("button", "ghost");
  readonly #copyJson = el("button", "ghost");
  readonly #quickResolve = el("button", "quick-button");
  readonly #quickExport = el("button", "quick-button");
  readonly #quickClear = el("button", "quick-button");
  readonly #quickClearAll = el("button", "quick-button danger");
  readonly #undo = el("div", "quick-undo");
  readonly #undoText = el("span", "", "");
  readonly #undoButton = el("button", "ghost small");
  #undoNotes: NoteView[] = [];
  #undoTimer = 0;
  readonly #panel = el("div", "menu-panel");
  readonly #views = el("div", "menu-views");
  readonly #viewButtons: Record<View, HTMLButtonElement> = { page: el("button", "menu-view"), site: el("button", "menu-view") };
  readonly #list = el("ol", "menu-list");
  readonly #clear = el("button", "ghost menu-clear");
  readonly #clearAll = el("button", "ghost menu-clear danger");
  readonly #confirm = el("div", "menu-confirm");
  readonly #confirmText = el("p", "", "");
  readonly #no = el("button", "primary");
  readonly #yes = el("button", "ghost danger");
  readonly #message = el("p", "hint");
  /** Le programme local manque : comment l'installer. */
  readonly #install = el("div", "menu-install");
  /** « Envoyer à », devant le choix de la session. */
  readonly #targetLabel = el("span", "");
  #hostMissing = false;
  /** Les notes de la page ouverte. */
  #notes: NoteView[] = [];
  /** Toutes les notes du site, celles de la page comprises. */
  #site: NoteView[] = [];
  #view: View = "page";
  #open = false;
  #editing = false;
  readonly actions: MenuActions;

  constructor(actions: MenuActions) {
    this.actions = actions;
    this.#toggle.type = "button";
    this.#toggle.setAttribute("aria-expanded", "false");
    this.#toggle.addEventListener("click", () => this.#setOpen(!this.#open));
    this.#clear.type = "button";
    this.#clear.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#clearResolved();
    });
    this.#clearAll.type = "button";
    this.#clearAll.addEventListener("click", (e) => {
      if (e.isTrusted) this.#askClearAll();
    });
    this.#no.type = "button";
    this.#yes.type = "button";
    this.#no.addEventListener("click", () => this.#cancelClearAll());
    this.#yes.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#doClearAll();
    });
    // « Oui » à gauche, sous le texte : un double-clic sur « Tout effacer » ne le touche pas.
    const answers = el("div", "actions");
    answers.append(this.#yes, this.#no);
    this.#confirm.append(this.#confirmText, answers);
    this.#confirm.hidden = true;
    this.#panel.hidden = true;
    this.#install.hidden = true;
    for (const view of ["page", "site"] as const) {
      const button = this.#viewButtons[view];
      button.type = "button";
      button.addEventListener("click", () => this.#show(view));
      this.#views.append(button);
    }
    this.#panel.append(this.#install, this.#views, this.#list, this.#message, this.#targetRow, this.#sendInPanel, this.#copyRow, this.#clear, this.#clearAll, this.#confirm);

    this.#target.append(this.#targetLabel, this.#targetSelect);
    this.#refresh.type = "button";
    this.#refresh.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#refreshTargets(true);
    });
    this.#targetRow.append(this.#target, this.#refresh);
    this.#targetSelect.addEventListener("focus", () => (this.#targetFocused = true));
    this.#targetSelect.addEventListener("blur", () => (this.#targetFocused = false));
    this.#targetSelect.addEventListener("change", (e) => {
      if (!e.isTrusted) return;
      const value = this.#targetSelect.value;
      void this.actions.setTarget(value === "" ? null : (this.#targetOptions[Number(value)] ?? null));
    });
    this.#quickSend.type = "button";
    this.#quickSend.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#send(this.#quickSend, this.#notes.filter((n) => stateOf(n) !== "resolved"));
    });
    for (const [button, format] of [[this.#copyAll, "markdown"], [this.#copyJson, "json"]] as const) {
      button.type = "button";
      button.addEventListener("click", (e) => {
        if (e.isTrusted) void this.#copy(this.#openShown(), format);
      });
      this.#copyRow.append(button);
    }
    this.#quickCopy.type = "button";
    this.#quickCopy.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#copy(this.#notes.filter((n) => stateOf(n) !== "resolved"), "markdown");
    });
    this.#sendInPanel.type = "button";
    this.#sendInPanel.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#send(this.#sendInPanel, this.#openShown());
    });
    for (const button of [this.#quickResolve, this.#quickExport, this.#quickClear, this.#quickClearAll, this.#undoButton]) {
      button.type = "button";
    }
    this.#quickResolve.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#resolveAll();
    });
    this.#quickExport.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      const error = await this.actions.openExport();
      if (error) this.#say(t("common.exportFailed", { error }), true);
    });
    this.#quickClear.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#clearResolved();
    });
    // La confirmation vit dans le panneau : le bouton express l'ouvre puis la montre.
    this.#quickClearAll.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      this.#setOpen(true);
      this.#show("page"); // la question porte sur les notes de la page : on les montre
      this.#askClearAll();
    });
    this.#undoButton.addEventListener("click", (e) => {
      if (e.isTrusted) void this.#undoResolveAll();
    });
    this.#undo.append(this.#undoText, this.#undoButton);
    this.#undo.hidden = true;
    this.#quick.append(this.#quickSend, this.#quickCopy, this.#quickResolve, this.#quickExport, this.#quickClear, this.#quickClearAll);
    const top = el("div", "menu-top");
    top.append(this.#quick, this.#toggle);
    this.element.append(top, this.#undo, this.#panel);
    this.#labelFixed();
    this.update([], []);
  }

  /** Les textes des boutons posés une fois pour toutes dans le constructeur. */
  #labelFixed(): void {
    const labels: Array<[HTMLElement, Key]> = [
      [this.#quickSend, "menu.sendToClaude"],
      [this.#quickCopy, "copy.button"],
      [this.#copyJson, "copy.json"],
      [this.#refresh, "menu.refresh"],
      [this.#quickResolve, "menu.resolveAll"],
      [this.#quickExport, "menu.export"],
      [this.#quickClear, "menu.clearResolvedShort"],
      [this.#quickClearAll, "menu.clearAllShort"],
      [this.#undoButton, "menu.undo"],
      [this.#clear, "menu.clearResolved"],
      [this.#clearAll, "menu.clearAll"],
      [this.#no, "menu.keep"],
      [this.#yes, "menu.yesClear"],
      [this.#targetLabel, "menu.sendTo"],
    ];
    for (const [node, key] of labels) node.textContent = t(key);
    this.#refresh.title = t("menu.refreshTitle");
    this.#copyJson.title = t("copy.jsonTitle");
  }

  /**
   * La langue a changé : boutons fixes, compte, liste (sauf pendant une modification), aide à
   * l'installation et choix de la session. Le message affiché et l'annulation gardent leur texte.
   */
  relabel(): void {
    this.#labelFixed();
    if (this.#install.childElementCount > 0) {
      this.#install.replaceChildren();
      this.setHostMissing(this.#hostMissing);
    }
    const confirming = !this.#confirm.hidden;
    this.update(this.#notes, this.#site);
    if (confirming) this.#askClearAll();
    if (this.#open) void this.#refreshTargets();
  }

  /** Une modification, une confirmation ou la liste des sessions est en cours : Échap s'arrête là. */
  get editing(): boolean {
    return this.#editing || !this.#confirm.hidden || this.#targetFocused;
  }

  update(notes: NoteView[], site: NoteView[]): void {
    this.#notes = notes;
    this.#site = site;
    this.#toggle.textContent = t("menu.count", { count: notes.length });
    this.#quickResolve.disabled = !notes.some((n) => stateOf(n) !== "resolved");
    const openCount = notes.filter((n) => stateOf(n) !== "resolved").length;
    this.#quickSend.hidden = !this.#canSend || this.#hostMissing;
    this.#quickCopy.hidden = !this.#quickSend.hidden;
    this.#quickCopy.disabled = openCount === 0;
    this.#quickSend.disabled = openCount === 0;
    this.#targetRow.hidden = !this.#canSend || this.#hostMissing;
    this.#quickClear.disabled = !notes.some((n) => stateOf(n) === "resolved");
    this.#quickClearAll.disabled = notes.length === 0;
    this.#layoutView();
    if (site.length === 0) this.#setOpen(false);
    if (this.#open && !this.#editing) this.#render();
  }

  /** Ce qui change avec la vue. Les boutons qui touchent toute la page n'existent que dans la sienne. */
  #layoutView(): void {
    const onPage = this.#view === "page";
    for (const view of ["page", "site"] as const) {
      const count = view === "page" ? this.#notes.length : this.#site.length;
      this.#viewButtons[view].textContent = t(view === "page" ? "menu.viewPage" : "menu.viewSite", { count });
      this.#viewButtons[view].setAttribute("aria-pressed", String(this.#view === view));
    }
    this.#clear.hidden = !onPage || !this.#notes.some((n) => stateOf(n) === "resolved");
    this.#cancelClearAll();
    const open = this.#openShown().length;
    this.#sendInPanel.hidden = !this.#canSend;
    this.#sendInPanel.disabled = open === 0 || this.#hostMissing;
    this.#sendInPanel.title = this.#hostMissing ? t("menu.sendNeedsHost") : "";
    this.#copyAll.textContent = t(onPage ? "copy.all" : "copy.site", { count: open });
    this.#copyAll.disabled = this.#copyJson.disabled = open === 0;
    this.#sendInPanel.textContent = onPage ? t("menu.sendToClaude") : t("menu.sendSite", { count: open });
  }

  /** Les notes ouvertes de la vue affichée : ce que le bouton du panneau envoie. */
  #openShown(): NoteView[] {
    return (this.#view === "page" ? this.#notes : this.#site).filter((n) => stateOf(n) !== "resolved");
  }

  #show(view: View): void {
    this.#editing = false;
    this.#view = view;
    this.#layoutView();
    this.#render();
  }

  close(): void {
    this.#editing = false;
    this.#cancelClearAll();
    this.#hideUndo();
    this.#setOpen(false);
  }

  /** Version d'essai (pas de programme local) : pas de bouton « Envoyer à Claude ». */
  /** Sans programme local, les notes restent dans le navigateur : on dit comment l'installer. */
  setHostMissing(missing: boolean): void {
    this.#hostMissing = missing;
    this.update(this.#notes, this.#site);
    this.#install.hidden = !missing;
    if (!missing || this.#install.childElementCount > 0) return;
    const command = "npm install -g markspot && markspot install";
    const code = el("code", "", command);
    const copy = el("button", "ghost small", t("menu.copy"));
    copy.type = "button";
    copy.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      void navigator.clipboard.writeText(command).then(
        () => (copy.textContent = t("menu.copied")),
        () => (copy.textContent = t("menu.selectCommand")),
      );
    });
    const row = el("div", "menu-install-row");
    row.append(code, copy);
    this.#install.append(el("strong", "", t("menu.installTitle")), el("p", "", t("menu.installText")), row);
  }

  setCanSend(canSend: boolean): void {
    this.#canSend = canSend;
    this.update(this.#notes, this.#site);
  }

  async #send(button: HTMLButtonElement, open: NoteView[]): Promise<void> {
    if (open.length === 0) return;
    button.disabled = true;
    const { text, error, choose } = await this.actions.sendToClaude(open);
    button.disabled = false;
    this.#say(text, error);
    if (choose) {
      await this.#refreshTargets();
      this.#targetSelect.focus();
    }
  }

  async #copy(notes: NoteView[], format: "markdown" | "json"): Promise<void> {
    if (notes.length === 0) return;
    const { text, error } = await this.actions.copy(notes, format);
    this.#say(text, error);
  }

  /** Remplit « Envoyer à » : les projets qui écoutent, plus le choix gardé s'il n'écoute pas. */
  async #refreshTargets(byHand = false): Promise<void> {
    if (!this.#canSend || this.#hostMissing || this.#targetFocused || this.#refreshing) return;
    this.#refreshing = true;
    this.#refresh.disabled = true;
    let loaded;
    try {
      loaded = await this.actions.loadTargets();
    } finally {
      this.#refreshing = false;
      this.#refresh.disabled = false;
    }
    // Le choix a pu être ouvert pendant la lecture : ne pas le refaire sous la souris.
    if (this.#targetFocused) return;
    const { listeners, chosen } = loaded;
    // Une option par dossier et par poste. Le poste ne s'affiche que si le nom existe sur deux postes, le
    // dossier parent que si deux dossiers d'un poste portent ce nom (suivi de l'empreinte s'il ne suffit pas).
    const groups = new Map<string, { target: SendTarget; parent: string; count: number; bypass: boolean }>();
    for (const l of listeners) {
      const key = `${l.name}\n${l.host}\n${l.dir ?? ""}`;
      const group = groups.get(key);
      if (group) {
        group.count++;
        group.bypass ||= l.bypass === true;
      }
      else groups.set(key, { target: { name: l.name, host: l.host, ...(l.dir ? { dir: l.dir } : {}) }, parent: l.parent ?? "", count: 1, bypass: l.bypass === true });
    }
    const hostsOf = (name: string) => new Set([...groups.values()].filter((g) => g.target.name === name).map((g) => g.target.host));
    const twinsOf = (t: SendTarget) => [...groups.values()].filter((g) => g.target.name === t.name && g.target.host === t.host);
    const label = (t: SendTarget) => {
      const twins = twinsOf(t);
      const parent = twins.find((g) => g.target.dir === t.dir)?.parent ?? "";
      const unclear = parent === "" || twins.filter((g) => g.parent === parent).length > 1;
      const where = [
        ...(twins.length > 1 ? [`${parent}${unclear && t.dir ? ` ${t.dir.slice(0, 4)}` : ""}`.trim()] : []),
        ...(t.host && hostsOf(t.name).size > 1 ? [t.host] : []),
      ].filter(Boolean);
      return where.length > 0 ? `${t.name} (${where.join(", ")})` : t.name;
    };
    const isChosen = (t: SendTarget) =>
      chosen !== null &&
      chosen.name === t.name &&
      (chosen.host ? chosen.host === t.host : hostsOf(t.name).size === 1) &&
      (chosen.dir ? chosen.dir === t.dir : twinsOf(t).length === 1);
    const options: HTMLOptionElement[] = [new Option(groups.size === 0 ? t("menu.noListener") : t("menu.chooseSession"), "")];
    this.#targetOptions = [];
    let selected = "";
    for (const { target, count, bypass } of groups.values()) {
      if (!target.name) {
        // Écoute d'une ancienne version, sans nom : on ne peut pas la viser.
        const old = new Option(t("menu.unnamedSession"), "");
        old.disabled = true;
        options.push(old);
        continue;
      }
      const value = String(this.#targetOptions.push(target) - 1);
      const text = count > 1 ? t("menu.sessionCount", { label: label(target), count }) : label(target);
      options.push(new Option(bypass ? t("menu.bypass", { label: text }) : text, value));
      if (isChosen(target)) selected = value;
    }
    const projects = this.#targetOptions.length;
    if (chosen && !listeners.some((l) => l.name === chosen.name && (!chosen.host || l.host === chosen.host) && (!chosen.dir || l.dir === chosen.dir))) {
      const value = String(this.#targetOptions.push(chosen) - 1);
      options.push(new Option(t("menu.notListening", { label: chosen.host ? `${chosen.name} (${chosen.host})` : chosen.name }), value));
      selected = value;
    }
    if (!chosen && projects === 1) selected = "0";
    this.#targetSelect.replaceChildren(...options);
    this.#targetSelect.value = selected;
    if (byHand) {
      this.#say(
        groups.size === 0 ? t("menu.noListenerHelp") : t("menu.listening", { count: projects }),
        false,
      );
    }
  }

  #say(text: string, error: boolean): void {
    // Ouvrir d'abord : l'ouverture redessine la liste et vide le message.
    if (text) this.#setOpen(true);
    this.#message.textContent = text;
    this.#message.classList.toggle("error", error);
  }

  async #resolveAll(): Promise<void> {
    const open = this.#notes.filter((n) => stateOf(n) !== "resolved");
    if (open.length === 0) return;
    this.#quickResolve.disabled = true;
    const { done, error } = await this.actions.resolveAll(open);
    this.#quickResolve.disabled = false;
    if (error) this.#say(error, true);
    if (done.length === 0) return;
    // L'annulation vit ici, hors de update() : les notes poussées pendant la boucle ne l'effacent pas.
    this.#undoNotes = done;
    this.#undoText.textContent = t("menu.resolvedUndo", { count: done.length });
    this.#undo.hidden = false;
    clearTimeout(this.#undoTimer);
    this.#undoTimer = setTimeout(() => this.#hideUndo(), UNDO_MS) as unknown as number;
  }

  async #undoResolveAll(): Promise<void> {
    const notes = this.#undoNotes;
    this.#hideUndo();
    let failed = 0;
    for (const note of notes) if (await this.actions.setResolved(note, false)) failed++;
    if (failed > 0) this.#say(t("menu.notReopened", { count: failed }), true);
  }

  #hideUndo(): void {
    clearTimeout(this.#undoTimer);
    this.#undoNotes = [];
    this.#undo.hidden = true;
  }

  /** Un message du service worker (par exemple une résolution refusée par le programme local). */
  notify(text: string): void {
    this.#say(text, true);
  }

  cancelEdit(): void {
    this.#editing = false;
    this.#cancelClearAll();
    this.#render();
  }

  #askClearAll(): void {
    const n = this.#notes.length;
    this.#confirmText.textContent = t("menu.confirmClearAll", { count: n });
    this.#clearAll.hidden = true;
    this.#confirm.hidden = false;
    this.#no.focus();
  }

  #cancelClearAll(): void {
    this.#confirm.hidden = true;
    this.#clearAll.hidden = this.#view !== "page" || this.#notes.length === 0;
  }

  async #doClearAll(): Promise<void> {
    this.#yes.disabled = true;
    const error = await this.actions.clearAll(this.#notes);
    this.#yes.disabled = false;
    this.#cancelClearAll();
    this.#message.textContent = error ? t("common.notCleared", { error }) : "";
    this.#message.classList.toggle("error", Boolean(error));
  }

  #setOpen(open: boolean): void {
    const opening = open && !this.#open;
    this.#open = open;
    this.#toggle.setAttribute("aria-expanded", String(open));
    this.#panel.hidden = !open;
    if (opening) {
      this.#view = this.#notes.length === 0 && this.#site.length > 0 ? "site" : "page";
      this.#layoutView();
    }
    if (open) this.#render();
    if (opening) void this.#refreshTargets();
  }

  #render(): void {
    this.#message.textContent = "";
    if (this.#view === "page") this.#list.replaceChildren(...this.#notes.map((note) => this.#item(note, true)));
    else this.#list.replaceChildren(...byPage(this.#site).map((group) => this.#pageGroup(group)));
    if (this.#list.childElementCount === 0) this.#list.append(el("li", "menu-empty", t("menu.empty")));
  }

  /** Une page du site et ses notes. Son titre l'ouvre dans un nouvel onglet. */
  #pageGroup(notes: NoteView[]): HTMLLIElement {
    const here = this.#notes.some((n) => n.annotation.id === notes[0]!.annotation.id);
    const { url, title } = notes.at(-1)!.annotation.page;
    const { pathname } = new URL(url);
    const group = el("li", "menu-page");
    const head = el("div", "menu-page-head");
    if (here) head.append(el("strong", "", title || pathname), el("span", "menu-here", t("menu.thisPage")));
    else {
      const link = el("a", "", title || pathname);
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = t("menu.openPage");
      head.append(link);
    }
    head.append(el("code", "", pathname));
    const list = el("ol", "menu-list");
    list.append(...notes.map((note) => this.#item(note, here)));
    group.append(head, list);
    return group;
  }

  /** here : la note est sur la page ouverte, un clic y va. Sinon elle s'envoie d'ici. */
  #item(note: NoteView, here: boolean): HTMLLIElement {
    const state = stateOf(note);
    const item = el("li", "menu-item");
    const go = here ? el("button", "menu-go") : el("div", "menu-go away");
    const { author } = note.annotation;
    const text = el("span", "menu-text");
    text.append(
      menuComment(note.annotation.comment),
      ...(author.kind === "agent" ? [el("span", "menu-author", t("overlay.author", { name: author.name }))] : []),
    );
    go.append(el("span", `menu-seq ${state}`, String(note.annotation.seq)), text);
    if (go instanceof HTMLButtonElement) {
      go.type = "button";
      go.setAttribute("aria-label", t("menu.goTo", { seq: note.annotation.seq }));
      go.addEventListener("click", () => this.actions.goTo(note));
    }
    const side = el("div", "menu-side");
    if (!here && this.#canSend && !this.#hostMissing && state !== "resolved") {
      const send = el("button", "ghost small", t("menu.sendOne"));
      send.type = "button";
      send.setAttribute("aria-label", t("menu.sendOneLabel", { seq: note.annotation.seq }));
      send.addEventListener("click", (e) => {
        if (e.isTrusted) void this.#send(send, [note]);
      });
      side.append(send);
    }
    if (state !== "resolved") {
      const copy = el("button", "ghost small", t("menu.copy"));
      copy.type = "button";
      copy.setAttribute("aria-label", t("copy.oneLabel", { seq: note.annotation.seq }));
      copy.addEventListener("click", (e) => {
        if (e.isTrusted) void this.#copy([note], "markdown");
      });
      side.append(copy);
    }
    const toggle = el("button", "ghost small", t(state === "resolved" ? "common.reopen" : "common.markResolved"));
    toggle.type = "button";
    toggle.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      toggle.disabled = true;
      const error = await this.actions.setResolved(note, state !== "resolved");
      toggle.disabled = false;
      this.#message.textContent = error ? t("common.notChanged", { error }) : "";
      this.#message.classList.toggle("error", Boolean(error));
    });
    side.append(toggle);
    if (state !== "resolved") {
      const edit = el("button", "ghost small", t("common.edit"));
      edit.type = "button";
      edit.addEventListener("click", () => this.#startEdit(item, note));
      side.append(edit);
    }
    const remove = el("button", "ghost small danger-text", t("common.delete"));
    remove.type = "button";
    remove.addEventListener("click", (e) => {
      if (e.isTrusted) this.#confirmDelete(item, note);
    });
    side.append(remove);
    item.append(go, el("span", `state ${state}`, stateLabel(state)), side);
    return item;
  }

  #startEdit(item: HTMLLIElement, note: NoteView): void {
    this.#editing = true;
    item.replaceChildren(
      commentForm(note, {
        save: (comment) => this.actions.edit(note, comment),
        done: () => this.cancelEdit(),
        cancel: () => this.cancelEdit(),
      }),
    );
  }

  /** « Supprimer » : la ligne devient une question, Oui retire la note, Non (ou Échap) annule. */
  #confirmDelete(item: HTMLLIElement, note: NoteView): void {
    this.#editing = true;
    const box = el("div", "menu-delete");
    const text = el("p", "", t("menu.confirmDelete", { seq: note.annotation.seq }));
    const yes = el("button", "danger", t("menu.yesDelete"));
    const no = el("button", "ghost", t("common.no"));
    yes.type = "button";
    no.type = "button";
    const answers = el("div", "actions");
    answers.append(yes, no);
    box.append(text, answers);
    item.replaceChildren(box);
    no.focus();
    no.addEventListener("click", (e) => {
      if (e.isTrusted) this.cancelEdit();
    });
    yes.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      yes.disabled = true;
      const error = await this.actions.clearOne(note);
      yes.disabled = false;
      if (error) {
        text.textContent = t("common.notDeleted", { error });
        text.classList.add("error");
        return;
      }
      this.cancelEdit();
    });
  }

  async #clearResolved(): Promise<void> {
    const resolved = this.#notes.filter((n) => stateOf(n) === "resolved");
    if (resolved.length === 0) return;
    this.#clear.disabled = true;
    const error = await this.actions.clearResolved(resolved);
    this.#clear.disabled = false;
    this.#message.textContent = error ? t("common.notCleared", { error }) : "";
    this.#message.classList.toggle("error", Boolean(error));
  }
}
