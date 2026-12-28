// Notes menu, in the top right corner during annotation mode. "This page": the list of the
// page's notes; "Whole site": those of the same origin, to find a note whose page no longer
// exists. "Group by" sorts both by page, priority or component. In the page, a click goes to the note, "Edit" changes the comment of an open note,
// and "Clear resolved notes" removes those Claude has already resolved.

import { t, type Key } from "../../../src/core/i18n.ts";
import { parseTracker } from "../../../src/core/issue.ts";
import { AGENT_NAMES, agentOf, type PublicListener, type SendTarget } from "../../../src/core/protocol.ts";
import { GROUPINGS, groupNotes, type Grouping, type NoteGroup } from "../../../src/core/groups.ts";
import { excerpt } from "../../../src/core/markdown.ts";
import { PRIORITIES, priorityOf, type Priority } from "../../../src/core/model.ts";
import { notesToSum } from "../../../src/core/pr-summary.ts";
import type { NoteView } from "../messages.ts";
import { CommentField } from "./comment-field.ts";

interface MenuActions {
  goTo(note: NoteView): void;
  /** Returns an error message, or null if it is saved. */
  edit(note: NoteView, comment: string, priority: Priority): Promise<string | null>;
  clearResolved(notes: NoteView[]): Promise<string | null>;
  clearAll(notes: NoteView[]): Promise<string | null>;
  /** Deletes this note only, open or resolved. */
  clearOne(note: NoteView): Promise<string | null>;
  /** Marks the note resolved (true) or reopens it (false). */
  setResolved(note: NoteView, resolved: boolean): Promise<string | null>;
  /** Resolves these notes; returns the ones that were resolved, and a message if some are missing. */
  resolveAll(notes: NoteView[]): Promise<{ done: NoteView[]; error: string | null }>;
  openExport(): Promise<string | null>;
  /** Starts the recording of the steps: the menu leaves until it stops. */
  record(): void;
  /** The "Setup" page, which says what to do and checks each step. */
  openSetup(): void;
  /** "Send to Claude"; returns the message to show, with choose: true when the person must pick a session. */
  sendToClaude(notes: NoteView[]): Promise<{ text: string; error: boolean; choose?: boolean }>;
  /** Copies these notes to the clipboard; returns the message to show. */
  copy(notes: NoteView[], format: "markdown" | "json"): Promise<{ text: string; error: boolean }>;
  /** Copies the summary of the resolved notes among these, for a pull request; returns the message to show. */
  copySummary(notes: NoteView[]): Promise<{ text: string; error: boolean }>;
  /** What the ticket form of this note needs. */
  issue(note: NoteView): IssueDraft;
  /** The sessions listening to this page, the project chosen for this site, and whether Codex is installed or listens. */
  loadTargets(): Promise<{ listeners: PublicListener[]; chosen: SendTarget | null; codex: boolean }>;
  setTarget(target: SendTarget | null): Promise<void>;
  /** The button and the results of the design review (design-review.ts), shown in the panel. */
  review: { readonly element: HTMLElement; readonly active: boolean };
}

const UNDO_MS = 8000;

/**
 * "Priority" and its list. onPicked: after a choice with the mouse, the focus goes back to the comment, where the next
 * letters are expected. At the keyboard each key can change the choice: the focus stays, and Enter saves.
 */
export function prioritySelect(current: Priority, onPicked: () => void): { element: HTMLElement; value(): Priority } {
  const element = el("label", "menu-choice priority-choice");
  const select = el("select", "menu-choice-select");
  select.append(...PRIORITIES.map((priority) => new Option(t(`priority.${priority}`), priority)));
  select.value = current;
  let byMouse = false;
  select.addEventListener("pointerdown", () => (byMouse = true));
  select.addEventListener("keydown", (e) => {
    byMouse = false;
    if (e.key !== "Enter") return;
    e.preventDefault();
    select.form?.requestSubmit();
  });
  select.addEventListener("change", () => {
    if (byMouse) onPicked();
  });
  element.append(el("span", "", t("priority.label")), select);
  return { element, value: () => select.value as Priority };
}

/**
 * The form that edits a comment and its priority, both in the menu and in a note's card.
 * save returns an error message, or null: done is then called.
 */
export function commentForm(
  note: NoteView,
  handlers: { save(comment: string, priority: Priority): Promise<string | null>; done(): void; cancel(): void },
): HTMLFormElement {
  const form = el("form", "menu-edit");
  const field = new CommentField({
    value: note.annotation.comment,
    label: t("menu.commentLabel", { seq: note.annotation.seq }),
    onEscape: handlers.cancel,
  });
  const priority = prioritySelect(priorityOf(note.annotation), () => field.focus());
  const message = el("p", "hint");
  const actions = el("div", "actions");
  const cancel = el("button", "ghost", t("common.cancel"));
  cancel.type = "button";
  const save = el("button", "primary", t("common.save"));
  save.type = "submit";
  actions.append(cancel, save);
  form.append(field.element, priority.element, message, actions);
  void field.ready.then(() => field.focus());
  cancel.addEventListener("click", (e) => {
    if (e.isTrusted) handlers.cancel();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const comment = field.value.trim();
    if (!comment) return field.focus();
    save.disabled = true;
    const error = await handlers.save(comment, priority.value());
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

/** A ticket about to be opened on GitHub or Linear. */
export interface IssueDraft {
  /** The repository or the team kept for this site, "" when there is none. */
  tracker: string;
  /** Copies the close-up, then opens the ticket, unless the form is gone meanwhile (wanted). Returns the message to show; changed: the note is to be read again first. */
  open(tracker: string, wanted: () => boolean): Promise<{ text: string; error: boolean; changed?: NoteView }>;
}

/** The button follows the choice kept for the site; the field takes both. */
export const issueLabel = (tracker: string): string => t(parseTracker(tracker)?.kind === "linear" ? "issue.linear" : "issue.github");

/** The form that opens a ticket, both in the menu and in a note's card. It says what leaves, each time. */
export function issueForm(draft: IssueDraft, handlers: { done(text: string, changed?: NoteView): void; cancel(): void }): HTMLFormElement {
  const form = el("form", "menu-edit issue-form");
  const open = el("button", "primary", t("issue.open"));
  const field = new CommentField({
    value: draft.tracker,
    label: t("issue.field"),
    placeholder: "acme/site",
    // Enter only moves to the button: the browser refuses the clipboard while the focus is in the field's frame.
    onEnter: () => open.focus(),
    onEscape: handlers.cancel,
  });
  const message = el("p", "hint error");
  message.setAttribute("role", "status");
  const actions = el("div", "actions");
  const cancel = el("button", "ghost", t("common.cancel"));
  open.type = cancel.type = "button";
  actions.append(cancel, open);
  form.append(el("strong", "", t("issue.field")), field.element, el("p", "hint warning", t("issue.warning")), message, actions);
  void field.ready.then(() => field.focus());
  cancel.addEventListener("click", (e) => {
    if (e.isTrusted) handlers.cancel();
  });
  open.addEventListener("click", async (e) => {
    if (!e.isTrusted) return;
    if (!parseTracker(field.value)) {
      message.textContent = t("issue.badTracker");
      return field.focus();
    }
    open.disabled = true;
    const { text, error, changed } = await draft.open(field.value, () => form.isConnected);
    open.disabled = false;
    if (!form.isConnected) return;
    if (error && !changed) message.textContent = text;
    else handlers.done(text, changed);
  });
  return form;
}

type NoteState = "pending" | "copied" | "open" | "resolved";
const STATE_KEY: Record<NoteState, Key> = { pending: "state.pending", copied: "state.copied", open: "state.open", resolved: "state.resolved" };
/** Read on every render: the language can change while the page is open. */
export const stateLabel = (state: NoteState): string => t(STATE_KEY[state]);
/** A resolved note shows as resolved, a copied note as copied, even if it is still waiting for the local program. */
export const stateOf = (note: NoteView): NoteState =>
  note.resolution ? "resolved" : note.copied ? "copied" : note.pending ? "pending" : "open";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The comment in the list: 90 characters at most, cut between two words, with "…". In full on hover. */
function menuComment(comment: string): HTMLSpanElement {
  const flat = comment.replace(/\s+/g, " ").trim();
  const span = el("span", "menu-comment", excerpt(flat));
  span.title = flat;
  return span;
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
  /** "Send to" + "Refresh" row: the button stays outside the label of the select. */
  readonly #targetRow = el("div", "menu-target-row");
  readonly #refresh = el("button", "ghost small");
  #refreshing = false;
  #targetFocused = false;
  /** The session of each option, by position: no real option has the value "", which is the empty choice. */
  #targetOptions: SendTarget[] = [];
  #canSend = true;
  /** Codex is installed or listens: the buttons say "agent" and not "Claude". */
  #codex = false;
  /** Replaces "Send to Claude" in the quick buttons when the local program is missing. */
  readonly #quickCopy = el("button", "quick-button send");
  readonly #copyRow = el("div", "menu-copy-row");
  /** The summary of the resolved notes, for a pull request. */
  readonly #copySummary = el("button", "ghost menu-clear");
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
  #undoTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #panel = el("div", "menu-panel");
  readonly #record = el("button", "ghost menu-record");
  readonly #views = el("div", "menu-views");
  readonly #viewButtons: Record<View, HTMLButtonElement> = { page: el("button", "menu-view"), site: el("button", "menu-view") };
  /** Outside the list, which is drawn again at each note received. */
  readonly #groupRow = el("label", "menu-choice");
  readonly #groupLabel = el("span", "");
  readonly #groupSelect = el("select", "menu-choice-select");
  #by: Grouping = "page";
  readonly #list = el("ol", "menu-list");
  readonly #clear = el("button", "ghost menu-clear");
  readonly #clearAll = el("button", "ghost menu-clear danger");
  readonly #confirm = el("div", "menu-confirm");
  readonly #confirmText = el("p", "", "");
  readonly #no = el("button", "primary");
  readonly #yes = el("button", "ghost danger");
  readonly #message = el("p", "hint");
  /** The local program is missing: how to install it. */
  readonly #install = el("div", "menu-install");
  /** "Send to", in front of the session select. */
  readonly #targetLabel = el("span", "");
  #hostMissing = false;
  /** The notes of the open page. */
  #notes: NoteView[] = [];
  /** All the notes of the site, including those of the page. */
  #site: NoteView[] = [];
  #view: View = "page";
  #open = false;
  #editing = false;
  #tracker = "";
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
    // "Yes" on the left, under the text: a double-click on "Clear all" does not hit it.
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
    this.#record.type = "button";
    this.#record.addEventListener("click", (e) => {
      if (e.isTrusted) this.actions.record();
    });
    this.#panel.append(this.#record, this.#install, this.actions.review.element, this.#views, this.#groupRow, this.#list, this.#message, this.#targetRow, this.#sendInPanel, this.#copyRow, this.#copySummary, this.#clear, this.#clearAll, this.#confirm);

    this.#groupRow.append(this.#groupLabel, this.#groupSelect);
    this.#groupSelect.append(...GROUPINGS.map((by) => new Option("", by)));
    this.#groupSelect.addEventListener("change", () => {
      this.#editing = false;
      this.#by = this.#groupSelect.value as Grouping;
      this.#render();
    });
    this.#copySummary.type = "button";
    this.#copySummary.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      const { text, error } = await this.actions.copySummary(this.#shown);
      this.#say(text, error);
    });

    this.#target.append(this.#targetLabel, this.#targetSelect);
    this.#refresh.type = "button";
    this.#refresh.addEventListener("click", (e) => {
      if (e.isTrusted) void this.refreshTargets(true);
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
    // The confirmation lives in the panel: the quick button opens the panel, then shows it.
    this.#quickClearAll.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      this.#setOpen(true);
      this.#show("page"); // the question is about the page's notes: show them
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

  /** Codex is installed or listens: a text outside the menu says "agent" too. */
  get codex(): boolean {
    return this.#codex;
  }

  get #sendKey(): Key {
    return this.#codex ? "menu.sendToAgent" : "menu.sendToClaude";
  }

  /** The texts of the buttons placed once and for all in the constructor. */
  #labelFixed(): void {
    const labels: Array<[HTMLElement, Key]> = [
      [this.#quickSend, this.#sendKey],
      [this.#quickCopy, "copy.button"],
      [this.#record, "menu.record"],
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
      [this.#groupLabel, "menu.groupBy"],
      [this.#copySummary, "summary.copy"],
    ];
    for (const [node, key] of labels) node.textContent = t(key);
    for (const option of this.#groupSelect.options) option.textContent = t(`menu.by.${option.value as Grouping}`);
    this.#refresh.title = t("menu.refreshTitle");
    this.#copyJson.title = t("copy.jsonTitle");
  }

  /**
   * The language changed: fixed buttons, count, list (except during an edit), install help
   * and session select. The message on screen and the undo keep their text.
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
    if (this.#open) void this.refreshTargets();
  }

  /** An edit, a confirmation or the session list is in progress: Escape stops there. */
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
    if (site.length === 0 && !this.actions.review.active) this.#setOpen(false);
    if (this.#open && !this.#editing) this.#render(true); // a note pushed right after a send does not hide its result
  }

  /** What changes with the view. The buttons that affect the whole page exist only in the page view. */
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
    this.#groupRow.hidden = this.#shown.length === 0;
    this.#copySummary.hidden = notesToSum(this.#shown).length === 0;
    this.#sendInPanel.textContent = onPage ? t(this.#sendKey) : t("menu.sendSite", { count: open });
  }

  /** The notes of the view on screen. */
  get #shown(): NoteView[] {
    return this.#view === "page" ? this.#notes : this.#site;
  }

  /** The open notes of the view on screen: what the panel button sends. */
  #openShown(): NoteView[] {
    return this.#shown.filter((n) => stateOf(n) !== "resolved");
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

  /** Without the local program, notes stay in the browser: the "Setup" page says what to do. */
  setHostMissing(missing: boolean): void {
    this.#hostMissing = missing;
    this.update(this.#notes, this.#site);
    this.#install.hidden = !missing;
    if (!missing || this.#install.childElementCount > 0) return;
    const open = el("button", "ghost small", t("menu.installOpen"));
    open.type = "button";
    open.addEventListener("click", (e) => {
      if (e.isTrusted) this.actions.openSetup();
    });
    this.#install.append(el("strong", "", t("menu.installTitle")), el("p", "", t("menu.installText")), open);
  }

  /** Trial version (no local program): no "Send to Claude" button. */
  setCanSend(canSend: boolean): void {
    this.#canSend = canSend;
    this.update(this.#notes, this.#site);
  }

  /** "Send back to Claude", in the card: same session choice and same messages as the menu's button. */
  send(note: NoteView): void {
    void this.#send(this.#quickSend, [note]);
  }

  async #send(button: HTMLButtonElement, open: NoteView[]): Promise<void> {
    if (open.length === 0) return;
    button.disabled = true;
    const { text, error, choose } = await this.actions.sendToClaude(open);
    button.disabled = false;
    this.#say(text, error);
    if (choose) {
      await this.refreshTargets();
      this.#targetSelect.focus();
    }
  }

  async #copy(notes: NoteView[], format: "markdown" | "json"): Promise<void> {
    if (notes.length === 0) return;
    const { text, error } = await this.actions.copy(notes, format);
    this.#say(text, error);
  }

  /** Fills "Send to": the projects that are listening, plus the saved choice if it is not listening. */
  async refreshTargets(byHand = false): Promise<void> {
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
    const { listeners, chosen, codex } = loaded;
    if (codex !== this.#codex) {
      this.#codex = codex;
      this.#quickSend.textContent = t(this.#sendKey);
      if (this.#view === "page") this.#sendInPanel.textContent = t(this.#sendKey);
    }
    // The select may have been opened during the read: do not rebuild it under the mouse.
    if (this.#targetFocused) return;
    // One option per folder, per computer and per agent. The agent shows only if Codex is one of them, the computer
    // only if the name exists on two computers, the parent folder only if two folders on one computer have that name
    // (followed by the hash if that is not enough).
    const groups = new Map<string, { target: SendTarget; parent: string; count: number; bypass: boolean }>();
    for (const l of listeners) {
      const key = `${l.name}\n${l.host}\n${l.dir ?? ""}\n${agentOf(l)}`;
      const group = groups.get(key);
      if (group) {
        group.count++;
        group.bypass ||= l.bypass === true;
      }
      else groups.set(key, { target: { name: l.name, host: l.host, ...(l.dir ? { dir: l.dir } : {}), ...(l.agent ? { agent: l.agent } : {}) }, parent: l.parent ?? "", count: 1, bypass: l.bypass === true });
    }
    const hostsOf = (name: string) => new Set([...groups.values()].filter((g) => g.target.name === name).map((g) => g.target.host));
    /** The folders with this name on this computer: two agents in one folder are not twins. */
    const twinsOf = (t: SendTarget) => [
      ...new Map([...groups.values()].filter((g) => g.target.name === t.name && g.target.host === t.host).map((g) => [g.target.dir, g])).values(),
    ];
    const showAgent = [...listeners, ...(chosen ? [chosen] : [])].some((t) => agentOf(t) === "codex");
    const agentName = (t: SendTarget) => (showAgent ? [AGENT_NAMES[agentOf(t)]] : []);
    const label = (t: SendTarget) => {
      const twins = twinsOf(t);
      const parent = twins.find((g) => g.target.dir === t.dir)?.parent ?? "";
      const unclear = parent === "" || twins.filter((g) => g.parent === parent).length > 1;
      const where = [
        ...(twins.length > 1 ? [`${parent}${unclear && t.dir ? ` ${t.dir.slice(0, 4)}` : ""}`.trim()] : []),
        ...(t.host && hostsOf(t.name).size > 1 ? [t.host] : []),
        ...agentName(t),
      ].filter(Boolean);
      return where.length > 0 ? `${t.name} (${where.join(", ")})` : t.name;
    };
    const isChosen = (t: SendTarget) =>
      chosen !== null &&
      chosen.name === t.name &&
      agentOf(chosen) === agentOf(t) &&
      (chosen.host ? chosen.host === t.host : hostsOf(t.name).size === 1) &&
      (chosen.dir ? chosen.dir === t.dir : twinsOf(t).length === 1);
    const options: HTMLOptionElement[] = [new Option(groups.size === 0 ? t("menu.noListener") : t("menu.chooseSession"), "")];
    this.#targetOptions = [];
    let selected = "";
    for (const { target, count, bypass } of groups.values()) {
      if (!target.name) {
        // Listener from an old version, without a name: it cannot be targeted.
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
    if (chosen && !listeners.some((l) => l.name === chosen.name && (!chosen.host || l.host === chosen.host) && (!chosen.dir || l.dir === chosen.dir) && agentOf(l) === agentOf(chosen))) {
      const value = String(this.#targetOptions.push(chosen) - 1);
      const where = [...(chosen.host ? [chosen.host] : []), ...agentName(chosen)].join(", ");
      options.push(new Option(t("menu.notListening", { label: where ? `${chosen.name} (${where})` : chosen.name }), value));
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
    // Open first: opening redraws the list and empties the message. Already open, an edit in the list stays.
    if (text && !this.#open) this.#setOpen(true);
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
    // The undo lives here, outside update(): notes pushed during the loop do not erase it.
    this.#undoNotes = done;
    this.#undoText.textContent = t("menu.resolvedUndo", { count: done.length });
    this.#undo.hidden = false;
    clearTimeout(this.#undoTimer);
    this.#undoTimer = setTimeout(() => this.#hideUndo(), UNDO_MS);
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

  /** The repository or the team kept for this site has changed: the buttons name it. */
  setTracker(tracker: string): void {
    this.#tracker = tracker;
    this.update(this.#notes, this.#site);
  }

  /** A message from the service worker (for example a resolution refused by the local program). */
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
    if (opening) void this.refreshTargets();
  }

  #render(keepMessage = false): void {
    if (!keepMessage) this.#message.textContent = "";
    // A single page is a single group: the plain list.
    if (this.#view === "page" && this.#by === "page") this.#list.replaceChildren(...this.#notes.map((note) => this.#item(note, true)));
    else this.#list.replaceChildren(...groupNotes(this.#shown, this.#by).map((group) => this.#group(group)));
    if (this.#list.childElementCount === 0) this.#list.append(el("li", "menu-empty", t("menu.empty")));
  }

  /** A group with its title, its notes, and the button that sends the open ones. */
  #group({ key, name, notes }: NoteGroup<NoteView>): HTMLLIElement {
    const group = el("li", "menu-page");
    const head = this.#by === "page" ? this.#pageHead(notes) : el("div", "menu-page-head");
    if (this.#by !== "page") head.append(el("strong", "", this.#by === "priority" ? t(`priority.${key as Priority}`) : (name ?? t("menu.others"))));
    const open = notes.filter((n) => stateOf(n) !== "resolved");
    if (open.length > 0 && this.#canSend && !this.#hostMissing) {
      const send = el("button", "ghost small", t("menu.sendGroup"));
      send.type = "button";
      send.addEventListener("click", (e) => {
        if (e.isTrusted) void this.#send(send, open);
      });
      head.append(send);
    }
    const here = new Set(this.#notes.map((n) => n.annotation.id));
    const list = el("ol", "menu-list");
    list.append(...notes.map((note) => this.#item(note, here.has(note.annotation.id))));
    group.append(head, list);
    return group;
  }

  /** The title of a page of the site opens it in a new tab. */
  #pageHead(notes: NoteView[]): HTMLDivElement {
    const here = this.#notes.some((n) => n.annotation.id === notes[0]!.annotation.id);
    const { url, title } = notes.at(-1)!.annotation.page;
    const { pathname } = new URL(url);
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
    return head;
  }

  /** here: the note is on the open page, a click goes to it. Otherwise it is sent from here. */
  #item(note: NoteView, here: boolean): HTMLLIElement {
    const state = stateOf(note);
    const item = el("li", "menu-item");
    const go = here ? el("button", "menu-go") : el("div", "menu-go away");
    const { author } = note.annotation;
    const text = el("span", "menu-text");
    const priority = priorityOf(note.annotation);
    text.append(
      menuComment(note.annotation.comment),
      ...(priority === "normal" ? [] : [el("span", `menu-priority ${priority}`, t(`priority.${priority}`))]),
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
      send.setAttribute("aria-label", t(this.#codex ? "menu.sendOneAgentLabel" : "menu.sendOneLabel", { seq: note.annotation.seq }));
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
    if (state !== "resolved" && !note.annotation.undoes) {
      const action = issueLabel(this.#tracker);
      const issue = el("button", "ghost small", action);
      issue.type = "button";
      issue.setAttribute("aria-label", t("issue.oneLabel", { action, seq: note.annotation.seq }));
      issue.addEventListener("click", (e) => {
        if (e.isTrusted) this.#startIssue(item, note);
      });
      side.append(issue);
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
    if (state !== "resolved" && !note.annotation.undoes) {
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
        save: (comment, priority) => this.actions.edit(note, comment, priority),
        done: () => this.cancelEdit(),
        cancel: () => this.cancelEdit(),
      }),
    );
  }

  #startIssue(item: HTMLLIElement, note: NoteView): void {
    this.#editing = true;
    this.#message.textContent = ""; // the one of the ticket before
    item.replaceChildren(
      issueForm(this.actions.issue(note), {
        done: (text, changed) => {
          this.cancelEdit();
          this.#say(text, changed !== undefined);
        },
        cancel: () => this.cancelEdit(),
      }),
    );
  }

  /** "Delete": the row becomes a question, Yes removes the note, No (or Escape) cancels. */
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
