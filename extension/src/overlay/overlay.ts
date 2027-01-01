// Overlay injected into the page by the service worker (Alt+C or a click on the icon).
// One instance per tab: a new injection toggles the mode.
// Everything lives in a closed shadow root, placed in the top layer (popover),
// so the page can neither read nor change the notes, and its styles do not apply there.

import { fromBase64 } from "../../../src/core/base64.ts";
import { buildExport } from "../../../src/core/export.ts";
import { beforeOffset, captureRatio, clampToViewport, contains, coversMost, visiblePart } from "../../../src/core/geometry.ts";
import { lastUndo, undoState } from "../../../src/core/changes.ts";
import { canCheck, compareElement, type Check } from "../../../src/core/check.ts";
import { currentLang, parseLangChoice, setLang, t, type Lang } from "../../../src/core/i18n.ts";
import { parseTracker, trackerText } from "../../../src/core/issue.ts";
import { cleanSteps, type RecordedStep, type Step } from "../../../src/core/steps.ts";
import { renderMarkdown } from "../../../src/core/markdown.ts";
import { notesToSum, renderPrSummary } from "../../../src/core/pr-summary.ts";
import { pageKeyOf, type Annotation, type Mark, type PageRect, type Priority, type Rect, type Resolution, type Viewport, type ViewportRect } from "../../../src/core/model.ts";
import { AGENT_NAMES } from "../../../src/core/protocol.ts";
import { LANG_KEY, langOf } from "../lang.ts";
import { readScreenWidths } from "../screens.ts";
import { OVERLAY_PORT, ask, type MaskBox, type NoteView, type OverlayPush, type OverlayReply } from "../messages.ts";
import { describeElement, readElement } from "./anchor.ts";
import { DesignReview, isShown } from "./design-review.ts";
import { CommentField } from "./comment-field.ts";
import { DrawingPad } from "./drawing-pad.ts";
import { EventsField } from "./events-field.ts";
import { StepsField } from "./steps-field.ts";
import { Recorder } from "./recorder.ts";
import { changesView, compareView, pageCompare } from "./changes-view.ts";
import { screensOf } from "./style-origin.ts";
import { ticketView } from "./ticket-view.ts";
import { covered, findMasks, swept } from "./masks.ts";
import { copyPng, copyText } from "./clipboard.ts";
import { commentForm, el, issueForm, issueLabel, NotesMenu, prioritySelect, stateLabel, stateOf, type IssueDraft } from "./menu.ts";
import css from "./overlay.css";

const DRAG_THRESHOLD = 6;
const FONT_FAMILY = "Markspot Atkinson";

const UNDO_TEXT = { open: "overlay.undoAsked", done: "overlay.undone", refused: "overlay.notUndone" } as const;
const CHECK_LABEL = { changed: "check.changed", same: "check.same", missing: "check.missing" } as const;
/** A single-page app draws its new page after the address changes: the checks wait, then follow what it draws. */
const SETTLE_MS = 300;
const SETTLE_LIMIT_MS = 5000;

/** Who resolved the note, by its id: the name in the file is not signed. */
const agentName = ({ author }: Resolution): string => (author.id === "codex" ? AGENT_NAMES.codex : "Claude");

type Mode = "idle" | "picking" | "composing" | "comparing" | "recording";

function place(node: HTMLElement, rect: Rect): void {
  node.style.left = `${rect.x}px`;
  node.style.top = `${rect.y}px`;
  node.style.width = `${rect.width}px`;
  node.style.height = `${rect.height}px`;
}

function toRect(r: DOMRect): Rect {
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function currentViewport(): Viewport {
  return {
    width: innerWidth,
    height: innerHeight,
    devicePixelRatio,
    scrollX,
    scrollY,
  };
}

const stateClass = stateOf;
/** Chrome stops a service worker that hears nothing for 30 s: it would no longer see the page change. */
const STAY_AWAKE_MS = 20_000;
/** After the 30th step, before its failed requests are read again: its request has seldom answered yet. */
const LAST_REQUEST_MS = 1000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What the capture "before" shows: the part of the page, its window then, and the size of the whole area if it is known. */
interface Shot { rect: Rect; viewport: Viewport; whole: { width: number; height: number } | null }

/** The capture "before" of a card is the one of the last reply, if there is one (host.ts). null: its window is not known. */
function shotOf({ annotation: { captures, mark, viewport }, turns }: NoteView, png: string): Shot | null {
  const header = new DataView(fromBase64(png).buffer); // of a PNG: its size
  const [width, height] = [header.getUint32(16), header.getUint32(20)];
  const is = (meta: { width: number; height: number } | undefined) => meta?.width === width && meta.height === height;
  const { zone, context } = turns.findLast((turn) => turn.captures?.zone)?.captures ?? {};
  if (zone && context && is(zone)) {
    const { x, y, ...size } = context.rect;
    const ratio = captureRatio({ zone, context }, [devicePixelRatio, ...(viewport ? [viewport.devicePixelRatio] : [])]);
    return { rect: zone.rect, viewport: { ...size, scrollX: x, scrollY: y, devicePixelRatio: ratio }, whole: null };
  }
  return viewport && is(captures.zone) ? { rect: mark.rect, viewport, whole: mark.rectInAnchor } : null;
}

/** Notes captured "after" from one image of the page. */
const AFTER_AT_ONCE = 20;
/** One pixel more on each side. */
const grown = ({ x, y, width, height }: Rect): Rect => ({ x: x - 1, y: y - 1, width: width + 2, height: height + 2 });

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function drawPng(canvas: HTMLCanvasElement, base64: string, maxWidth: number, maxHeight: number) {
  const bitmap = await createImageBitmap(new Blob([fromBase64(base64)], { type: "image/png" }));
  const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.style.width = `${Math.round(bitmap.width * scale)}px`;
  canvas.style.height = `${Math.round(bitmap.height * scale)}px`;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
}

function loadFonts(): void {
  for (const weight of [400, 700]) {
    const url = chrome.runtime.getURL(`dist/fonts/atkinson-${weight}.woff2`);
    const face = new FontFace(FONT_FAMILY, `url(${url})`, { weight: String(weight) });
    document.fonts.add(face);
    face.load().catch(() => {
      // Font refused by the page (CSP): the CSS fallback stack takes over.
    });
  }
}

/**
 * The pointer is in an empty part of the page: the element found is only a large container.
 * It cannot be marked with a click; an area can still be drawn over it.
 */
function isBackdrop(element: Element): boolean {
  if (element === document.body) return true;
  // A full-screen video, drawing, link or button can be marked, even with children.
  if (element.childElementCount === 0 || element.matches("a, button, video, canvas, object, svg")) return false;
  if ([...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim())) return false;
  return element.localName === "main" || coversMost(toRect(element.getBoundingClientRect()), innerWidth, innerHeight);
}

class Overlay {
  readonly #host = document.createElement("markspot-overlay");
  readonly #root = this.#host.attachShadow({ mode: "closed" });
  readonly #layer = el("div", "layer");
  readonly #highlight = el("div", "highlight");
  readonly #label = el("div", "label");
  readonly #drag = el("div", "drag");
  readonly #bar = el("div", "bar");
  readonly #pins = el("div", "pins");
  /** Each pin with its note, to move it where its element is now. */
  #placed: [HTMLButtonElement, Annotation][] = [];
  #panel: HTMLElement | null = null;
  /** Removes the listeners of the open panel when it closes. */
  #panelListeners: AbortController | null = null;
  readonly #menu: NotesMenu;
  readonly #review = new DesignReview((elements, comment, signal) => void this.#noteGap(elements, comment, signal));

  #mode: Mode = "idle";
  /** Cancels an edit or a deletion in progress in the card (Escape). */
  #cardCancel: (() => void) | null = null;
  /** The note whose card is open: reopened in the new language if the language changes. */
  #cardNote: NoteView | null = null;
  /** Shows the state of the request to undo in the open card, each time the notes change. */
  #showUndo: (() => void) | null = null;
  /** Shows the result of the check in the open card, each time the page is read again. */
  #showCheck: (() => void) | null = null;
  /** What the page showed of each fix, by note id. In memory only: read again from the page. */
  #checks = new Map<string, { resolvedAt: string; check: Check }>();
  /** Stops the checks that follow a change of page without a reload. */
  #settling: AbortController | null = null;
  /** The capture "before" shown over the page: follows its element, and leaves with the card. */
  #compared: { place: () => void; remove: () => void } | null = null;
  /** The captures "after" in progress: one at a time. */
  #afterShots: Promise<void> = Promise.resolve();
  /** The message of the bar, read again if the language changes. */
  #barMessage: (() => string) | null = null;
  #barKey = false;
  /** The notes of the open page: the only ones that have a pin. */
  #notes: NoteView[] = [];
  /** All the notes of the site, including those of the page. */
  #site: NoteView[] = [];
  #page = "";
  /** The repository or the team kept for this site, "" when there is none. */
  #tracker = "";
  /** The button of the open card that names it. */
  #cardIssue: HTMLButtonElement | null = null;
  #port: chrome.runtime.Port | null = null;
  #target: Element | null = null;
  #dragStart: { x: number; y: number } | null = null;
  #dragging = false;
  #draftId: string | null = null;
  /** The screenshot of the reply being written in the card: thrown away when the card closes. */
  #replyDraft: string | null = null;
  #frame = 0;
  /** Present while the mode is on: stops watching the page. */
  #following: AbortController | null = null;
  /** Present during a recording only: it holds the listeners. */
  #recorder: Recorder | null = null;
  #awake: ReturnType<typeof setInterval> | undefined;
  /** The recorded steps that wait for the next note. */
  #steps: Step[] = [];

  constructor() {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    this.#root.adoptedStyleSheets = [sheet];
    this.#highlight.append(this.#label);
    this.#menu = new NotesMenu({
      goTo: (note) => void this.#goTo(note),
      edit: (note, comment, priority) => this.#edit(note, comment, priority),
      clearResolved: (notes) => this.#clearNotes(notes, false),
      clearAll: (notes) => this.#clearNotes(notes, true),
      clearOne: (note) => this.#clearOne(note),
      setResolved: (note, resolved) => this.#setResolved(note, resolved),
      resolveAll: (notes) => this.#resolveAll(notes),
      sendToClaude: async (notes) => {
        const reply = await ask({ type: "send", ids: notes.map((n) => n.annotation.id) });
        if (!reply.ok) return { text: t("overlay.notSent", { error: reply.error }), error: true };
        if (reply.type === "choose") return { text: t("overlay.chooseSession"), error: true, choose: true };
        if (reply.type !== "sent") return { text: t("overlay.notSent", { error: t("common.unexpected") }), error: true };
        const where = [...(reply.host ? [reply.host] : []), ...(reply.agent ? [AGENT_NAMES[reply.agent]] : [])].join(", ");
        const to = where ? `${reply.to} (${where})` : reply.to;
        return { text: t(reply.listening > 0 ? "overlay.sent" : "overlay.sentNotListening", { count: reply.count, to }), error: false };
      },
      copy: (notes, format) => this.#copy(notes, format),
      copySummary: async (notes) => {
        const error = await copyText(renderPrSummary(notes));
        return error ? { text: t("copy.failed", { error }), error: true } : { text: t("summary.done", { count: notesToSum(notes).length }), error: false };
      },
      issue: (note) => this.#issue(note),
      loadTargets: async () => {
        const reply = await ask({ type: "targets" });
        return reply.ok && reply.type === "targets" ? reply : { listeners: [], chosen: null, codex: false };
      },
      setTarget: async (target) => {
        await ask({ type: "setTarget", target });
      },
      record: () => this.#record([]),
      openSetup: () => void ask({ type: "openSetup" }),
      openExport: async () => {
        const reply = await ask({ type: "openExport" });
        return reply.ok ? null : reply.error;
      },
      review: this.#review,
    });
    this.#menu.element.hidden = true;
    const top = el("div", "top");
    top.append(this.#bar, this.#menu.element);
    this.#root.append(this.#layer, this.#review.outlines, this.#pins, this.#highlight, this.#drag, top);

    for (const [name, value] of Object.entries({
      position: "fixed",
      inset: "0",
      width: "100vw",
      height: "100vh",
      "max-width": "none",
      "max-height": "none",
      margin: "0",
      padding: "0",
      border: "0",
      background: "transparent",
      overflow: "visible",
      "pointer-events": "none",
      "z-index": "2147483647",
      display: "block",
      transition: "none", // the page's own must not fade the overlay out during a capture
    })) {
      this.#host.style.setProperty(name, value, "important");
    }
    this.#host.setAttribute("popover", "manual");
    document.documentElement.append(this.#host);
    this.#host.showPopover();

    this.#layer.addEventListener("pointermove", (e) => this.#onMove(e));
    this.#layer.addEventListener("pointerdown", (e) => this.#onDown(e));
    this.#layer.addEventListener("pointerup", (e) => this.#onUp(e));
    // The pointer leaves the page, or moves over the menu or a pin.
    this.#layer.addEventListener("pointerleave", () => this.#clearTarget());
    // What is typed in the overlay does not bubble up to the page's listeners (shortcuts, input).
    // The comment is typed in an extension iframe, which the page does not see at all. This is
    // for the rest (bar, buttons) and for the fallback field, which a capture listener on window
    // still sees (#announceField then tells it that a field is open).
    for (const type of [
      "keydown",
      "keyup",
      "keypress",
      "input",
      "beforeinput",
      "textInput",
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "paste",
      "cut",
      "copy",
    ]) {
      this.#root.addEventListener(type, (e) => e.stopPropagation());
    }
    new MutationObserver(() => this.#announceField()).observe(this.#root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    addEventListener("keydown", (e) => this.#onKey(e), true);
    addEventListener("scroll", () => this.#schedule(), { capture: true, passive: true });
    addEventListener("resize", () => this.#schedule(), { passive: true });
    // A single-page app changes address without reloading: the pins follow.
    navigation?.addEventListener("currententrychange", () => {
      if (this.#mode === "idle" || pageKeyOf(location.href) === this.#page) return;
      if (this.#cardNote) this.#closePanel();
      this.#review.stop(); // its results are those of the page before
      this.#setSite(this.#site);
      this.#checkSettling();
    });
    // The page leaves, or goes to the browser's memory: the recording goes on in the next one.
    addEventListener("pagehide", () => {
      this.#settling?.abort();
      if (!this.#endRecording()) return;
      this.#bar.hidden = true;
      this.#mode = "idle";
    });
    addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      this.#port?.disconnect(); // Chrome closed it when the page left
      this.#port = null;
      this.#checkSettling(); // stopped when the page left
      void this.resume();
    });
    // Fallback if the port is closed (service worker asleep): the saved choice changes here too.
    chrome.storage.onChanged.addListener((changes, area) => {
      const change = changes[LANG_KEY];
      if (area === "local" && change) this.#applyLang(langOf(parseLangChoice(change.newValue)));
    });
    loadFonts();
  }

  /**
   * The root is closed: the page does not see that a field has the focus and may take the letters
   * for itself. So as long as a field is shown, the host element declares itself a modal dialog.
   */
  #announceField(): void {
    const open = [...this.#root.querySelectorAll("textarea, iframe")].some((field) => !field.closest("[hidden]"));
    if (open === this.#host.hasAttribute("aria-modal")) return;
    if (open) {
      this.#host.setAttribute("role", "dialog");
      this.#host.setAttribute("aria-modal", "true");
    } else {
      this.#host.removeAttribute("role");
      this.#host.removeAttribute("aria-modal");
    }
  }

  async toggle(): Promise<void> {
    if (this.#mode === "recording") await this.#stopRecording();
    else if (this.#mode !== "idle") this.#stop();
    else if (!(await this.resume())) {
      await this.#start();
      const count = this.#steps.length;
      if (count > 0) this.#showBar(() => t("overlay.stepsKept", { count }), true);
    }
  }

  /** Goes on with the recording of this tab, begun in another page. false: there is none. */
  async resume(): Promise<boolean> {
    this.#listen();
    const reply = await ask({ type: "steps" });
    if (this.#mode === "recording") return true; // asked twice
    if (!reply.ok || reply.type !== "steps") return false;
    const start = reply.steps[0];
    // Alt+C on another site, before the service worker has seen that the recording could not go on.
    const elsewhere = reply.recording && start?.kind === "open" && new URL(start.url).origin !== location.origin;
    if (elsewhere) void ask({ type: "keepSteps", steps: reply.steps, recording: false });
    if (!reply.recording || elsewhere) {
      this.#steps = cleanSteps(reply.steps);
      return false;
    }
    this.#record(reply.steps);
    const status = await ask({ type: "status" });
    if (status.ok && status.type === "status") this.#applyLang(status.lang);
    return true;
  }

  async #start(): Promise<void> {
    const status = await ask({ type: "status" });
    if (status.ok && status.type === "status") this.#applyLang(status.lang);
    this.#menu.setCanSend(status.ok && status.type === "status" && status.native);
    this.#menu.setHostMissing(status.ok && status.type === "status" && status.missing);
    await this.#refresh();
    this.#startPicking();
    void this.#menu.refreshTargets(); // says which agents the buttons name
    // A page still loading does not show the fix yet: opening the card will take the capture.
    if (document.readyState === "complete") {
      void this.#captureAfter(this.#notes);
      this.#checkPins();
    } else addEventListener("load", () => this.#checkPins(), { once: true });
  }

  /**
   * Changes the language of what is on screen: the bar, the menu, the open card. A new note box
   * or an edit in progress stays as is: the typed text is not lost.
   */
  #applyLang(lang: Lang): void {
    if (lang === currentLang()) return;
    setLang(lang);
    if (!this.#bar.hidden) this.#renderBar();
    this.#menu.relabel();
    this.#review.render();
    this.#renderPins();
    if (this.#cardNote && !this.#cardCancel) {
      const id = this.#cardNote.annotation.id;
      const fresh = this.#notes.find((n) => n.annotation.id === id);
      this.#closePanel();
      if (fresh) void this.#openCard(fresh);
    }
  }

  // ------------------------------------------------------------ modes

  #startPicking(): void {
    this.#closePanel();
    this.#mode = "picking";
    this.#layer.classList.add("active");
    this.#pins.hidden = false;
    this.#menu.element.hidden = false;
    this.#showBar(() => t("overlay.pickHint"), true);
    this.#follow();
  }

  #stop(): void {
    this.#clearSteps();
    this.#hide("idle");
  }

  /** Leaves the page to the person: only the bar of a recording stays. */
  #hide(mode: "idle" | "recording"): void {
    this.#settling?.abort();
    this.#discardDraft();
    this.#closePanel();
    this.#mode = mode;
    this.#layer.classList.remove("active");
    this.#highlight.hidden = true;
    this.#drag.hidden = true;
    this.#bar.hidden = true;
    this.#pins.hidden = true;
    this.#following?.abort();
    this.#following = null;
    this.#review.stop();
    this.#menu.close();
    this.#menu.element.hidden = true;
    this.#target = null;
    this.#dragStart = null;
    this.#dragging = false;
  }

  // ------------------------------------------------------- recording

  /** steps: those of the pages before this one. */
  #record(steps: RecordedStep[]): void {
    this.#hide("recording");
    this.#steps = [];
    this.#recorder = new Recorder(this.#host, steps, (now, full) => {
      if (full) return void this.#stopWhenFull(now);
      void ask({ type: "keepSteps", steps: now, recording: true });
      this.#showBar(() => t("overlay.recording", { count: now.length }), false);
    });
    this.#awake = setInterval(() => void ask({ type: "steps" }), STAY_AWAKE_MS);
    this.#recorder.start();
  }

  /** Gives the steps, or null when no recording is in progress. */
  #endRecording(): RecordedStep[] | null {
    const steps = this.#recorder?.stop() ?? null;
    this.#recorder = null;
    clearInterval(this.#awake);
    return steps;
  }

  /** The 30th step: kept at once, as it may leave the page, then its request has a moment to fail. */
  async #stopWhenFull(steps: RecordedStep[]): Promise<void> {
    const recorder = this.#recorder;
    this.#bar.hidden = true;
    await ask({ type: "stopSteps", steps });
    await sleep(LAST_REQUEST_MS);
    // Otherwise the page has left, or Alt+C has stopped it meanwhile.
    if (this.#recorder === recorder) await this.#stopRecording(true);
  }

  /** "Stop", Alt+C or the 30th step (full): the person then marks what is wrong. */
  async #stopRecording(full = false): Promise<void> {
    const until = this.#recorder?.until;
    const steps = this.#endRecording();
    if (!steps) return;
    this.#bar.hidden = true;
    const reply = await ask({ type: "stopSteps", steps, until });
    this.#steps = cleanSteps(reply.ok && reply.type === "steps" ? reply.steps : steps);
    await this.#start();
    this.#checkSettling(); // the app may still draw a page opened during the recording
    const count = this.#steps.length;
    this.#showBar(() => t(full ? "overlay.stepsFull" : "overlay.stepsRecorded", { count }), true);
  }

  #clearSteps(): void {
    if (this.#steps.length > 0) void ask({ type: "clearSteps" });
    this.#steps = [];
  }

  #onKey(event: KeyboardEvent): void {
    if (this.#mode === "recording") return; // a step like another
    if (!event.isTrusted || event.key !== "Escape") return;
    if (this.#mode === "idle" && !this.#panel) return;
    event.preventDefault();
    event.stopPropagation();
    this.#escape();
  }

  /** Escape, typed in the page or in the comment iframe. */
  #escape(): void {
    // A list of choices in use: Escape leaves it, and nothing else is lost.
    const active = this.#root.activeElement;
    if (active instanceof HTMLSelectElement) return active.blur();
    // An edit or a deletion in progress in the card is cancelled first.
    if (this.#cardCancel) {
      const cancel = this.#cardCancel;
      this.#cardCancel = null;
      cancel();
      return;
    }
    // An edit in progress in the menu is cancelled first, without leaving the mode.
    if (this.#menu.editing) {
      this.#menu.cancelEdit();
      return;
    }
    if (this.#mode === "composing") {
      this.#discardDraft();
      this.#startPicking();
    } else if (this.#mode === "picking") {
      this.#stop();
    } else {
      this.#closePanel();
    }
  }

  // ---------------------------------------------------------- picking

  #pick(x: number, y: number): Element | null {
    return (
      document
        .elementsFromPoint(x, y)
        .find((e) => e !== this.#host && e !== document.documentElement && e !== document.body) ?? document.body
    );
  }

  #clearTarget(): void {
    this.#target = null;
    this.#highlight.hidden = true;
  }

  #onMove(event: PointerEvent): void {
    if (!event.isTrusted || this.#mode !== "picking") return;
    if (this.#dragStart) {
      const dx = event.clientX - this.#dragStart.x;
      const dy = event.clientY - this.#dragStart.y;
      if (!this.#dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        this.#dragging = true;
        this.#highlight.hidden = true;
        this.#drag.hidden = false;
      }
      if (this.#dragging) place(this.#drag, this.#dragRect(event));
      return;
    }
    this.#hover(event);
  }

  #hover(event: PointerEvent): void {
    const picked = this.#pick(event.clientX, event.clientY);
    if (!picked || isBackdrop(picked)) {
      this.#clearTarget();
      return;
    }
    this.#target = picked;
    place(this.#highlight, toRect(this.#target.getBoundingClientRect()));
    const text = (this.#target as HTMLElement).innerText?.replace(/\s+/g, " ").trim().slice(0, 32);
    this.#label.textContent = text ? t("overlay.element", { tag: this.#target.localName, text }) : this.#target.localName;
    this.#highlight.hidden = false;
  }

  #onDown(event: PointerEvent): void {
    if (!event.isTrusted || this.#mode !== "picking" || event.button !== 0) return;
    event.preventDefault();
    // A click can come with no movement before it: after Escape, or by touch.
    this.#hover(event);
    this.#dragStart = { x: event.clientX, y: event.clientY };
    this.#dragging = false;
    this.#layer.setPointerCapture(event.pointerId);
  }

  #onUp(event: PointerEvent): void {
    if (!event.isTrusted || this.#mode !== "picking" || !this.#dragStart) return;
    const region = this.#dragging ? this.#dragRect(event) : null;
    this.#dragStart = null;
    this.#dragging = false;
    this.#drag.hidden = true;
    this.#highlight.hidden = true;
    if (region) void this.#markRegion(region);
    else if (this.#target) void this.#markElement(this.#target);
  }

  #dragRect(event: PointerEvent): Rect {
    const start = this.#dragStart ?? { x: event.clientX, y: event.clientY };
    return {
      x: Math.min(start.x, event.clientX),
      y: Math.min(start.y, event.clientY),
      width: Math.abs(event.clientX - start.x),
      height: Math.abs(event.clientY - start.y),
    };
  }

  /** A result of the design review: goes to its first element still shown and opens a note to read again. Nothing is saved yet. */
  async #noteGap(elements: Iterable<Element>, comment: string, over: AbortSignal): Promise<void> {
    /** A new note, a reply or an edit is open: what is typed there is not lost. */
    const busy = () => {
      if (this.#mode === "picking" && !this.#cardCancel) return false;
      if (this.#panel) this.#menu.notify(t("review.busy")); // no panel: a screenshot is being taken
      return true;
    };
    if (busy()) return;
    const element = [...elements].find((one) => one.isConnected && isShown(one));
    if (!element) return this.#menu.notify(t("review.gone"));
    element.scrollIntoView({ block: "center", behavior: "instant" });
    await sleep(120);
    // The review was stopped, or the page changed, while it scrolled.
    if (over.aborted || busy()) return;
    if (!element.isConnected || !isShown(element)) return this.#menu.notify(t("review.gone"));
    await this.#markElement(element, comment);
  }

  #markElement(element: Element, comment = ""): Promise<void> {
    const box = toRect(element.getBoundingClientRect());
    return this.#compose(element, box, "element", { x: 0, y: 0, width: box.width, height: box.height }, comment);
  }

  /** An area keeps the smallest element that contains it: Claude always has a text and a selector. */
  #markRegion(region: Rect): Promise<void> {
    let anchor: Element | null = this.#pick(region.x + region.width / 2, region.y + region.height / 2);
    while (anchor && anchor.parentElement && !contains(toRect(anchor.getBoundingClientRect()), region)) {
      anchor = anchor.parentElement;
    }
    const element = anchor ?? document.body;
    const box = element.getBoundingClientRect();
    return this.#compose(element, region, "region", {
      x: region.x - box.x,
      y: region.y - box.y,
      width: region.width,
      height: region.height,
    });
  }

  // -------------------------------------------------------- composing

  async #compose(element: Element, zoneInViewport: Rect, kind: Mark["kind"], rectInAnchor: Rect, comment = ""): Promise<void> {
    const zone = visiblePart(zoneInViewport, innerWidth, innerHeight);
    if (!zone) return;
    this.#mode = "composing";
    this.#layer.classList.remove("active");
    const viewport = currentViewport();
    const pageZone = { ...zone, x: zone.x + viewport.scrollX, y: zone.y + viewport.scrollY } as PageRect;
    const mark: Mark = { kind, anchor: describeElement(element), rect: pageZone, rectInAnchor };

    const reply = await this.#shoot(zone, pageZone, viewport);

    // Escape during the screenshot: the person has left, the draft is thrown away.
    if (this.#mode !== "composing") {
      if (reply.ok && reply.type === "captured") void ask({ type: "discard", draftId: reply.draftId });
      return;
    }
    if (!reply.ok || reply.type !== "captured") {
      this.#startPicking();
      const error = reply.ok ? null : reply.error;
      this.#showBar(() => t("overlay.captureFailed", { error: error ?? t("common.unexpected") }), false);
      return;
    }
    this.#draftId = reply.draftId;
    this.#bar.hidden = true;
    await this.#openComposer(element, mark, viewport, reply.png, reply.masked, comment);
  }

  /** The screenshot of a zone, without Markspot on it. */
  async #shoot(zone: Rect, pageZone: PageRect, viewport: Viewport): Promise<OverlayReply> {
    this.#host.style.setProperty("visibility", "hidden", "important");
    await nextFrame();
    await nextFrame();
    const reply = await this.#capture(zone, pageZone, viewport).catch((error: Error): OverlayReply => ({ ok: false, error: error.message }));
    this.#host.style.setProperty("visibility", "visible", "important");
    return reply;
  }

  /** A screenshot where everything sensitive is covered, or none. */
  async #capture(zone: Rect, pageZone: PageRect, viewport: Viewport): Promise<OverlayReply> {
    return this.#masked((masks) => ask({ type: "capture", zone: zone as ViewportRect, pageZone, viewport, masks }));
  }

  async #masked(capture: (masks: MaskBox[]) => Promise<OverlayReply>): Promise<OverlayReply> {
    let seen = findMasks(this.#host);
    let masks = seen;
    let reply = await capture(masks);
    // The page may have moved between the read and the image. A second try, covering the path;
    // if a secret still gets out of it, no image is kept.
    for (let left = 1; reply.ok; left--) {
      const moved = findMasks(this.#host);
      if (moved.length >= seen.length && covered(moved, masks)) break;
      if (reply.type === "captured") void ask({ type: "discard", draftId: reply.draftId });
      if (left === 0) reply = { ok: false, error: t("overlay.moving") };
      else reply = await capture((masks = swept(seen, moved)));
      seen = moved;
    }
    return reply;
  }

  /** Where the element of a note is now in the window. null: gone or hidden, what is there now is something else. */
  #anchorZone({ mark }: Annotation): Rect | null {
    const found = this.#anchorOf(mark);
    if (!found?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
    const box = toRect(found.getBoundingClientRect());
    const { x, y, width, height } = mark.rectInAnchor;
    // The element may have changed size; a drawn region keeps its own.
    return mark.kind === "element" ? box : { x: box.x + x, y: box.y + y, width, height };
  }

  /** The same, if it shows as much as the window allows. null: nothing to compare. */
  #afterZone(annotation: Annotation): Rect | null {
    const zone = this.#anchorZone(annotation);
    if (!zone) return null;
    const seen = visiblePart(zone, innerWidth, innerHeight);
    const whole = (size: number, shown: number, room: number) => shown >= Math.min(size, room) - 1;
    return seen && whole(zone.width, seen.width, innerWidth) && whole(zone.height, seen.height, innerHeight) ? seen : null;
  }

  /**
   * Captures, in one go, the elements of the notes Claude resolved, once the page was loaded again after the fix.
   * Never scrolls: a note out of the window gets its capture when its card opens.
   */
  #captureAfter(notes: NoteView[]): Promise<void> {
    return (this.#afterShots = this.#afterShots.then(() => this.#shootAfter(notes)).catch(() => undefined));
  }

  async #shootAfter(notes: NoteView[]): Promise<void> {
    const loaded = notes.filter(
      ({ annotation, resolution }) =>
        resolution?.author.kind === "agent" && annotation.captures.zone && performance.timeOrigin > Date.parse(resolution.resolvedAt),
    );
    if (loaded.length === 0) return;
    const needed = await ask({ type: "needAfter", ids: loaded.map((n) => n.annotation.id) });
    if (!needed.ok || needed.type !== "needAfter") return;
    const missing = new Set(needed.ids);
    const locate = () => loaded.flatMap((note) => {
      const zone = missing.has(note.annotation.id) ? this.#afterZone(note.annotation) : null;
      return zone ? [{ note, zone }] : [];
    }).slice(0, AFTER_AT_ONCE);
    if (locate().length === 0 || this.#mode === "idle") return;
    // Transparent, not hidden: the overlay keeps receiving the clicks, which would otherwise reach the page.
    this.#host.style.setProperty("opacity", "0", "important");
    try {
      await nextFrame();
      await nextFrame();
      const shots = locate();
      if (shots.length === 0) return;
      const viewport = currentViewport();
      const reply = await this.#masked((masks) => ask({ type: "captureZones", zones: shots.map(({ zone }) => zone as ViewportRect), viewport, masks }));
      if (!reply.ok || reply.type !== "zones") return;
      for (const [i, { note, zone }] of shots.entries()) {
        const now = this.#afterZone(note.annotation);
        const png = reply.pngs[i];
        // Moved during the capture: the image may show something else. The next opening tries again.
        if (!png || !now || !contains(grown(now), zone) || !contains(grown(zone), now)) continue;
        await ask({ type: "saveAfter", id: note.annotation.id, resolvedAt: note.resolution!.resolvedAt, png });
      }
    } finally {
      this.#host.style.setProperty("opacity", "1", "important");
    }
  }

  // ------------------------------------------------------------ checks

  /** Reads again the element of each fix that the page was loaded after. */
  #check(notes: NoteView[]): void {
    for (const note of notes) {
      const { annotation, resolution } = note;
      if (!canCheck(note, this.#site, performance.timeOrigin)) {
        this.#checks.delete(annotation.id);
        continue;
      }
      let found: NodeListOf<Element> | null = null;
      try {
        found = document.querySelectorAll(annotation.mark.anchor.selector);
      } catch {
        // a selector the page cannot read finds nothing
      }
      const seen = found?.length === 1 ? readElement(found[0]!) : null;
      const check = compareElement(annotation, seen, currentViewport());
      if (check) this.#checks.set(annotation.id, { resolvedAt: resolution!.resolvedAt, check });
      else this.#checks.delete(annotation.id);
    }
  }

  /** A fix older than this page, and only heard of now. While the page loads, #start checks it at the end. */
  #checkHeard(note: NoteView): void {
    if (document.readyState !== "complete" || this.#mode === "idle" || this.#mode === "recording") return;
    if (!canCheck(note, this.#site, performance.timeOrigin) || this.#checkOf(note)) return;
    this.#check([note]);
    this.#renderPins();
    this.#showCheck?.();
  }

  #checkPins(): void {
    if (this.#mode === "idle") return;
    this.#check(this.#notes);
    this.#renderPins();
    this.#showCheck?.();
  }

  /** Checks the notes of a page opened without a reload, while the app draws it: nothing says when it is done. Not while the pins are hidden. */
  #checkSettling(): void {
    this.#settling?.abort();
    if (this.#mode === "idle" || this.#mode === "recording") return;
    const { signal } = (this.#settling = new AbortController());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      timer = undefined;
      const before = JSON.stringify([...this.#checks]);
      this.#check(this.#notes);
      // Pins drawn again for nothing would lose the click or the focus they have.
      if (JSON.stringify([...this.#checks]) !== before) this.#checkPins();
    };
    const plan = () => void (timer ??= setTimeout(read, SETTLE_MS));
    const observer = new MutationObserver((records) => {
      if (records.some(({ target }) => target !== this.#host)) plan();
    });
    observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(end);
    };
    // One last time: a transition ends without changing the document.
    const end = setTimeout(() => {
      stop();
      read();
    }, SETTLE_LIMIT_MS);
    signal.addEventListener("abort", stop);
    plan();
  }

  /** Nothing for a note reopened, fixed again or undone since. */
  #checkOf(note: NoteView): Check | null {
    const known = this.#checks.get(note.annotation.id);
    return known && known.resolvedAt === note.resolution?.resolvedAt && canCheck(note, this.#site, performance.timeOrigin) ? known.check : null;
  }

  /** The values come from the page: text only. */
  #checkView({ result, differences }: Check, resolution: Resolution): HTMLElement[] {
    if (result !== "changed") {
      return [el("p", "", t(result === "same" ? "overlay.checkSame" : "overlay.checkMissing", { name: agentName(resolution) }))];
    }
    const value = (raw: string | null) => (raw === null ? t("overlay.checkAbsent") : raw || t("overlay.checkEmpty"));
    const list = el("ul", "check-list");
    list.tabIndex = 0; // a long list scrolls with the keyboard too
    for (const { name, before, after } of differences) {
      const item = el("li", "");
      item.append(el("strong", "", name === "text" ? t("overlay.checkText") : name), el("span", "", `${value(before)} → ${value(after)}`));
      list.append(item);
    }
    return [list];
  }

  /** The box opens directly on the screenshot, ready for drawing. value: the comment to start from. */
  async #openComposer(element: Element, mark: Mark, viewport: Viewport, png: string, masked: number, value: string): Promise<void> {
    const panel = el("form", "panel composer wide");
    const bar = el("div", "panel-bar");
    bar.append(el("span", "panel-title", t("overlay.newNote")), el("span", "grip"));
    // Read once: what leaves with the note is what the person saw here.
    const reading = ask({ type: "events" });
    let pad: DrawingPad | null = null;
    let capture: HTMLElement;
    try {
      const bitmap = await createImageBitmap(new Blob([fromBase64(png)], { type: "image/png" }));
      pad = new DrawingPad(bitmap, Math.min(560, innerWidth - 60));
      capture = pad.element;
    } catch {
      // Unreadable image: a simple thumbnail, without drawing.
      const preview = el("canvas", "preview");
      void drawPng(preview, png, 316, 160);
      capture = preview;
      panel.classList.remove("wide");
    }
    const events = new EventsField(await reading, (ids) => ask({ type: "events", excerpts: true, ids }), () => field.focus());
    // A removed line stays out, even if this note is cancelled.
    const steps = new StepsField(this.#steps, (left) => {
      this.#steps = left;
      void ask(left.length > 0 ? { type: "keepSteps", steps: left.map((step) => ({ ...step, at: 0 })), recording: false } : { type: "clearSteps" });
      field.focus();
    });
    // Escape during decoding: the person has left.
    if (this.#mode !== "composing") {
      this.#discardDraft();
      return;
    }
    const field = new CommentField({
      value,
      label: t("overlay.comment"),
      placeholder: t("overlay.placeholder"),
      onEnter: () => void submit(),
      onEscape: () => this.#escape(),
    });
    const priority = prioritySelect("normal", () => field.focus());
    const screens = el("label", "screens");
    const attachScreens = el("input", "");
    attachScreens.type = "checkbox";
    screens.append(attachScreens, t("overlay.attachScreens"));
    const hint = el("p", "hint", masked > 0 ? `${t("overlay.masked")} ${t("overlay.enterHint")}` : t("overlay.enterHint"));
    const actions = el("div", "actions");
    const cancel = el("button", "ghost", t("common.cancel"));
    cancel.type = "button";
    const save = el("button", "primary", t("overlay.saveNote"));
    save.type = "submit";
    const copyImage = el("button", "ghost", t("copy.image"));
    copyImage.type = "button";
    const copy = el("button", "ghost", t("copy.button"));
    copy.type = "button";
    actions.append(cancel, copyImage, copy, save);
    panel.append(bar, capture, field.element, priority.element, steps.element, events.element, screens, hint, actions);

    copyImage.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      const image = pad ? await pad.toPng() : new Blob([fromBase64(png)], { type: "image/png" });
      const error = image ? await copyPng(image) : t("common.unexpected");
      hint.textContent = error ? t("copy.failed", { error }) : t("copy.imageDone");
      hint.classList.toggle("error", Boolean(error));
      field.focus();
    });
    copy.addEventListener("click", (e) => {
      if (e.isTrusted) void submit(true);
    });

    /** andCopy: the note is saved, then copied. */
    const submit = async (andCopy = false) => {
      if (save.disabled) return;
      const comment = field.value.trim();
      const draftId = this.#draftId;
      if (!comment || !draftId) {
        field.focus();
        return;
      }
      save.disabled = copy.disabled = true;
      let marked = mark;
      if (attachScreens.checked) {
        const widths = await readScreenWidths();
        // Escape meanwhile: the person has left.
        if (this.#draftId !== draftId) return;
        marked = { ...mark, anchor: { ...mark.anchor, screens: screensOf(element, widths, viewport, this.#root) } };
      }
      const reply = await ask({
        type: "save",
        draftId,
        url: location.href,
        title: document.title,
        mark: marked,
        viewport,
        comment,
        priority: priority.value(),
        strokes: pad?.strokes ?? [],
        events: events.attached,
        steps: steps.steps,
      });
      save.disabled = copy.disabled = false;
      if (!reply.ok || reply.type !== "saved") {
        hint.textContent = t("overlay.noteNotSaved", { error: reply.ok ? t("common.unexpected") : reply.error });
        hint.classList.add("error");
        return;
      }
      this.#draftId = null;
      this.#clearSteps();
      this.#upsert(reply.note);
      this.#startPicking();
      const seq = reply.note.annotation.seq;
      const copied = andCopy ? await this.#copy([reply.note], "markdown") : null;
      this.#showBar(() => copied?.text ?? t("overlay.noteSaved", { seq }), true);
    };
    panel.addEventListener("submit", (e) => {
      e.preventDefault();
      void submit();
    });
    cancel.addEventListener("click", () => {
      this.#discardDraft();
      this.#startPicking();
    });

    const pageZone = mark.rect;
    const home = () => ({ ...pageZone, x: pageZone.x - scrollX, y: pageZone.y - scrollY });
    this.#openPanel(panel, home, bar);
    // The box appears when one can type in it. The iframe also loads in an invisible element.
    panel.style.visibility = "hidden";
    await field.ready;
    if (this.#panel !== panel) return;
    this.#placePanel(panel, home()); // the warning of the fallback field may have made it taller
    panel.style.visibility = "";
    field.focus();
  }

  #discardDraft(): void {
    if (this.#draftId) void ask({ type: "discard", draftId: this.#draftId });
    this.#draftId = null;
  }

  #discardReply(): void {
    if (this.#replyDraft) void ask({ type: "discard", draftId: this.#replyDraft });
    this.#replyDraft = null;
  }

  // ------------------------------------------------------------ panels

  /**
   * Opens a panel near "home()" and makes it draggable by its bar.
   * home is read again on double-click: the area or the pin may have moved with scrolling.
   */
  #openPanel(panel: HTMLElement, home: () => Rect, bar: HTMLElement): void {
    this.#closePanel();
    this.#panel = panel;
    this.#root.append(panel);
    this.#placePanel(panel, home());
    this.#makeDraggable(panel, bar, home);
  }

  #makeDraggable(panel: HTMLElement, bar: HTMLElement, home: () => Rect): void {
    const THRESHOLD = 3;
    let start: { x: number; y: number; left: number; top: number } | null = null;
    let moving = false;
    const moveTo = (left: number, top: number) => {
      const at = clampToViewport(left, top, { width: panel.offsetWidth, height: panel.offsetHeight }, { width: innerWidth, height: innerHeight });
      panel.style.left = `${at.x}px`;
      panel.style.top = `${at.y}px`;
    };
    const end = () => {
      start = null;
      moving = false;
      bar.classList.remove("grabbing");
    };
    bar.tabIndex = 0;
    bar.setAttribute("role", "button");
    bar.setAttribute("aria-label", t("overlay.movePanel"));
    // Keeps the focus in the comment field during the drag.
    bar.addEventListener("mousedown", (e) => e.preventDefault());
    bar.addEventListener("pointerdown", (e) => {
      if (!e.isTrusted || e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, left: panel.offsetLeft, top: panel.offsetTop };
    });
    bar.addEventListener("pointermove", (e) => {
      if (!e.isTrusted || !start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moving && Math.hypot(dx, dy) < THRESHOLD) return;
      moving = true;
      bar.classList.add("grabbing");
      moveTo(start.left + dx, start.top + dy);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) bar.addEventListener(type, end);
    bar.addEventListener("dblclick", (e) => {
      if (e.isTrusted) this.#placePanel(panel, home());
    });
    bar.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 40 : 10;
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!delta) return;
      e.preventDefault();
      moveTo(panel.offsetLeft + delta[0]!, panel.offsetTop + delta[1]!);
    });
    // The panel grows afterwards (thumbnail, enlarged field) or the window shrinks: it stays visible.
    const keepInside = () => {
      if (panel.isConnected && !panel.hidden) moveTo(panel.offsetLeft, panel.offsetTop);
    };
    const listeners = new AbortController();
    this.#panelListeners = listeners;
    const observer = new ResizeObserver(keepInside);
    observer.observe(panel);
    listeners.signal.addEventListener("abort", () => observer.disconnect());
    addEventListener("resize", keepInside, { passive: true, signal: listeners.signal });
  }

  /** Places the panel below the area if there is room, otherwise above, without leaving the window. */
  #placePanel(panel: HTMLElement, near: Rect): void {
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const gap = 10;
    const below = near.y + near.height + gap;
    const top = below + height <= innerHeight ? below : Math.max(gap, near.y - height - gap);
    const left = Math.min(Math.max(gap, near.x), innerWidth - width - gap);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  #closePanel(): void {
    this.#compared?.remove();
    this.#discardReply();
    this.#cardCancel = null;
    this.#cardNote = null;
    this.#showUndo = null;
    this.#showCheck = null;
    this.#panelListeners?.abort();
    this.#panelListeners = null;
    this.#panel?.remove();
    this.#panel = null;
  }

  /** message is read again on every render: the bar follows a language change. */
  #showBar(message: () => string, withKey: boolean): void {
    this.#barMessage = message;
    this.#barKey = withKey;
    this.#renderBar();
    this.#bar.hidden = false;
  }

  #renderBar(): void {
    this.#bar.replaceChildren(el("span", "", this.#barMessage?.() ?? ""));
    this.#bar.classList.toggle("recording", this.#recorder !== null);
    if (this.#recorder) {
      const stop = el("button", "", t("overlay.stopRecording"));
      stop.type = "button";
      stop.addEventListener("click", (e) => {
        if (e.isTrusted) void this.#stopRecording();
      });
      this.#bar.append(stop);
    }
    if (this.#barKey) {
      const key = el("span", "key-hint");
      key.append(el("kbd", "", t("overlay.escKey")), document.createTextNode(t("overlay.toExit")));
      this.#bar.append(key);
    }
  }

  // -------------------------------------------------------------- pins

  async #refresh(): Promise<void> {
    const tracker = ask({ type: "tracker" });
    // The list is shown as soon as it comes: later, it would undo a note pushed meanwhile.
    const reply = await ask({ type: "list" });
    if (reply.ok && reply.type === "notes") this.#setSite(reply.notes);
    const kept = await tracker;
    if (kept.ok && kept.type === "tracker") this.#setTracker(kept.tracker ?? "");
  }

  /** The service worker has read the whole list again: changes made while the connection was cut show here. */
  async #reread(): Promise<void> {
    if (this.#recorder) return; // #start reads the list at the end. Not while it runs: its own list may be from before.
    await this.#refresh();
    const card = this.#cardNote?.annotation.id;
    if (card && !this.#site.some((n) => n.annotation.id === card)) this.#closePanel();
    for (const note of this.#notes) this.#checkHeard(note);
  }

  /** Keeps the notes of the site, and picks out those of the open page. */
  #setSite(site: NoteView[]): void {
    this.#page = pageKeyOf(location.href);
    this.#site = site;
    this.#notes = site.filter((n) => pageKeyOf(n.annotation.page.url) === this.#page);
    this.#renderPins();
    this.#menu.update(this.#notes, this.#site);
    // Reopened or fixed again elsewhere: the card would show the diff of an earlier fix. Edited elsewhere: an earlier comment.
    const card = this.#cardNote;
    const fresh = card && this.#site.find((n) => n.annotation.id === card.annotation.id);
    if (fresh && !this.#cardCancel && (fresh.resolution?.resolvedAt !== card.resolution?.resolvedAt || fresh.annotation.comment !== card.annotation.comment)) void this.#openCard(fresh);
    else {
      this.#showUndo?.();
      this.#showCheck?.();
    }
  }

  #anchorOf({ anchor }: Mark): Element | null {
    try {
      return document.querySelector(anchor.selector);
    } catch {
      return null;
    }
  }

  /** Top left corner of the area, recomputed from the anchor if it is still there. */
  #pinPosition(annotation: Annotation): { x: number; y: number } {
    const { rect, rectInAnchor } = annotation.mark;
    const found = this.#anchorOf(annotation.mark);
    if (found) {
      const box = found.getBoundingClientRect();
      return { x: box.x + rectInAnchor.x, y: box.y + rectInAnchor.y };
    }
    return { x: rect.x - scrollX, y: rect.y - scrollY };
  }

  /** The service worker pushes the notes resolved or removed while the page is open. */
  #listen(): void {
    if (this.#port) return;
    const port = chrome.runtime.connect({ name: OVERLAY_PORT });
    this.#port = port;
    port.onMessage.addListener((push: OverlayPush) => {
      if (push.type === "note") {
        this.#upsert(push.note);
        this.#checkHeard(push.note);
      }
      else if (push.type === "removed") this.#remove([push.id]);
      else if (push.type === "refresh") void this.#reread();
      else if (push.type === "lang") this.#applyLang(push.lang);
      else this.#menu.notify(push.text);
    });
    port.onDisconnect.addListener(() => {
      if (this.#port !== port) return;
      this.#port = null;
      // The service worker stopped: without a port, the page would miss the changes, and the worker the end of a recording.
      // Not while Markspot is closed on the page: connecting wakes the worker up.
      if (this.#mode !== "idle" && chrome.runtime?.id) this.#listen();
    });
  }

  #upsert(note: NoteView): void {
    this.#setSite(
      [...this.#site.filter((n) => n.annotation.id !== note.annotation.id), note].sort((a, b) => a.annotation.seq - b.annotation.seq),
    );
  }

  #remove(ids: string[]): void {
    const gone = new Set(ids);
    if (!this.#site.some((n) => gone.has(n.annotation.id))) return;
    if (this.#cardNote && gone.has(this.#cardNote.annotation.id)) this.#closePanel();
    this.#setSite(this.#site.filter((n) => !gone.has(n.annotation.id)));
  }

  /** Scrolls to the note's element, then opens its card near the pin. */
  async #goTo(note: NoteView): Promise<void> {
    const anchor = this.#anchorOf(note.annotation.mark);
    if (anchor) anchor.scrollIntoView({ block: "center", behavior: "instant" });
    else scrollTo({ top: Math.max(0, note.annotation.mark.rect.y - innerHeight / 3), behavior: "instant" });
    await sleep(120);
    this.#renderPins();
    await this.#openCard(note);
  }

  async #edit(note: NoteView, comment: string, priority: Priority): Promise<string | null> {
    const reply = await ask({ type: "edit", id: note.annotation.id, comment, priority });
    if (!reply.ok) return reply.error;
    if (reply.type !== "edited") return t("common.unexpected");
    this.#upsert(reply.note);
    return null;
  }

  /** A single note: if it was not removed, it is a failure (already cleared elsewhere?). */
  async #clearOne(note: NoteView): Promise<string | null> {
    const reply = await ask({ type: "clear", ids: [note.annotation.id], includeOpen: true });
    if (!reply.ok) return reply.error;
    if (reply.type !== "cleared") return t("common.unexpected");
    this.#remove(reply.ids);
    if (reply.ids.includes(note.annotation.id)) return null;
    return reply.error ?? t("overlay.noteNotFound");
  }

  /** "Copy for Claude": works without the local program. The copied notes change state. */
  async #copy(shown: NoteView[], format: "markdown" | "json"): Promise<{ text: string; error: boolean }> {
    const cut = shown.filter((n) => n.omittedTurns > 0).map((n) => n.annotation.id);
    const whole = cut.length > 0 ? await ask({ type: "wholeNotes", ids: cut }) : null;
    const wholeById = new Map(whole?.ok && whole.type === "notes" ? whole.notes.map((n) => [n.annotation.id, n]) : []);
    const notes = shown.map((n) => wholeById.get(n.annotation.id) ?? n);
    const annotations = notes.map((n) => n.annotation);
    const byId = new Map(notes.map((n) => [n.annotation.id, n]));
    const text =
      format === "markdown"
        ? renderMarkdown(notes)
        : // Without the images: too heavy for a paste.
          JSON.stringify(buildExport(annotations, () => null, new Date(), (a) => byId.get(a.id)?.resolution ?? null, (a) => byId.get(a.id)), null, 2);
    const error = await copyText(text);
    if (error) return { text: t("copy.failed", { error }), error: true };
    const reply = await ask({ type: "copied", notes: notes.map((n) => ({ id: n.annotation.id, turn: n.turns.at(-1)?.id ?? "" })) });
    if (reply.ok && reply.type === "notes") {
      // A service worker that Chrome started again may not have its list yet: a note missing from the reply stays.
      const site = new Map(reply.notes.map((n) => [n.annotation.id, n]));
      for (const n of this.#site) if (!site.has(n.annotation.id)) site.set(n.annotation.id, byId.has(n.annotation.id) ? { ...n, copied: true } : n);
      this.#setSite([...site.values()].sort((a, b) => a.annotation.seq - b.annotation.seq));
    }
    return { text: t("copy.done", { count: notes.length }), error: false };
  }

  #setTracker(tracker: string): void {
    this.#tracker = tracker;
    this.#menu.setTracker(tracker);
    if (this.#cardIssue) this.#cardIssue.textContent = issueLabel(tracker);
  }

  /** "Create a GitHub issue": the close-up goes to the clipboard, the text to the address of a new tab. */
  #issue({ annotation }: NoteView): IssueDraft {
    // Only a capture taken by the extension went through the masks, and only the signature of the note proves it.
    const covered = annotation.author.kind === "user" && annotation.source.kind === "extension";
    const reading = covered ? ask({ type: "thumbnail", id: annotation.id, original: true }) : null;
    const copyShot = async (): Promise<string | null> => {
      if (!reading) return t("issue.uncovered");
      const shot = await reading;
      if (!shot.ok) return shot.error;
      if (shot.type !== "thumbnail" || !shot.png) return t("issue.uncovered");
      return copyPng(new Blob([fromBase64(shot.png)], { type: "image/png" }));
    };
    return {
      tracker: this.#tracker,
      open: async (tracker, wanted) => {
        // Before the tab opens: the browser refuses the clipboard to a page behind another.
        const missing = await copyShot();
        if (!wanted()) return { text: "", error: true };
        const reply = await ask({ type: "openIssue", id: annotation.id, tracker, comment: annotation.comment, image: missing === null });
        if (!reply.ok) return { text: t("issue.notOpened", { error: reply.error }), error: true };
        if (reply.type === "changed") {
          this.#upsert(reply.note);
          return { text: t("issue.changed"), error: true, changed: reply.note };
        }
        this.#setTracker(trackerText(parseTracker(tracker)!));
        return { text: missing === null ? t("issue.opened") : t("issue.openedNoImage", { error: missing }), error: false };
      },
    };
  }

  async #clearNotes(notes: NoteView[], includeOpen: boolean): Promise<string | null> {
    const reply = await ask({ type: "clear", ids: notes.map((n) => n.annotation.id), includeOpen });
    if (!reply.ok) return reply.error;
    if (reply.type !== "cleared") return t("common.unexpected");
    // Even on error, the notes already removed disappear from the page.
    this.#remove(reply.ids);
    return reply.error ? t("overlay.partlyCleared", { count: reply.ids.length, error: reply.error }) : null;
  }

  /** One by one, in order: the worker knows whether each note is queued or with the local program. */
  async #resolveAll(notes: NoteView[]): Promise<{ done: NoteView[]; error: string | null }> {
    const done: NoteView[] = [];
    for (const note of notes) {
      if (!(await this.#setResolved(note, true))) done.push(note);
    }
    const missed = notes.length - done.length;
    return { done, error: missed > 0 ? t("overlay.partlyResolved", { done: done.length, missed }) : null };
  }

  async #setResolved(note: NoteView, resolved: boolean): Promise<string | null> {
    const reply = await ask(
      resolved ? { type: "resolve", id: note.annotation.id, reply: "" } : { type: "reopen", id: note.annotation.id },
    );
    if (!reply.ok) return reply.error;
    if (reply.type !== "state") return t("common.unexpected");
    this.#upsert(reply.note);
    return null;
  }

  #renderPins(): void {
    // A request to undo would cover the pin of its note, whose card already shows it.
    const ids = new Set(this.#notes.map((n) => n.annotation.id));
    this.#placed = this.#notes.filter(({ annotation: { undoes } }) => !undoes || !ids.has(undoes.id)).map((note) => {
      const { annotation } = note;
      const pin = el("button", `pin ${stateClass(note)}`, String(annotation.seq));
      pin.type = "button";
      const check = this.#checkOf(note);
      if (check) pin.classList.add(`check-${check.result}`);
      const state = [stateLabel(stateClass(note)), ...(check ? [t(CHECK_LABEL[check.result])] : [])].join(", ");
      pin.setAttribute("aria-label", t("overlay.pinLabel", { seq: annotation.seq, state, comment: annotation.comment.slice(0, 60) }));
      pin.addEventListener("click", () => void this.#openCard(note));
      return [pin, annotation];
    });
    this.#pins.replaceChildren(...this.#placed.map(([pin]) => pin));
    this.#placePins();
  }

  /** Moves the pins without making them again: a click or the focus in progress stays. */
  #placePins(): void {
    // Every place is read before the first write: the browser computes the layout once.
    const places = this.#placed.map(([, annotation]) => this.#pinPosition(annotation));
    for (const [i, [pin]] of this.#placed.entries()) Object.assign(pin.style, { left: `${places[i]!.x}px`, top: `${places[i]!.y}px` });
  }

  /** The page can move without a scroll: a panel opens, an element leaves, an image loads. */
  #follow(): void {
    if (this.#following) return;
    const { signal } = (this.#following = new AbortController());
    const move = () => this.#schedule();
    const size = new ResizeObserver(move);
    let body: HTMLElement | null = null;
    // A page can replace its body, or not have one yet; an SVG document never has one.
    const watchBody = () => {
      if (document.body === body) return;
      size.disconnect();
      body = document.body;
      if (body) size.observe(body);
    };
    watchBody();
    const changes = new MutationObserver(() => {
      watchBody();
      move();
    });
    changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    // In a body of a fixed height, only its end tells where a movement stopped.
    for (const type of ["transitionend", "animationend"]) document.addEventListener(type, move, { capture: true, passive: true, signal });
    signal.addEventListener("abort", () => {
      changes.disconnect();
      size.disconnect();
    });
  }

  #schedule(): void {
    if (this.#frame || this.#mode === "idle") return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#placePins();
      this.#review.place();
      this.#compared?.place();
    });
  }

  /**
   * "Reply", in the card of a resolved note: a new screenshot of the element, shown before anything leaves, and a field.
   * parts: what the form replaces in the card.
   */
  async #startReply(note: NoteView, panel: HTMLElement, parts: HTMLElement[]): Promise<void> {
    const { annotation, resolution } = note;
    if (!resolution) return;
    const form = el("form", "card-answer");
    const restore = () => {
      this.#cardCancel = null;
      this.#discardReply();
      form.remove();
      for (const part of parts) part.hidden = false;
      // Answered again meanwhile: the card shows an answer that is no longer the last one.
      const fresh = this.#site.find((n) => n.annotation.id === annotation.id);
      if (fresh && fresh.resolution?.resolvedAt !== resolution.resolvedAt) void this.#openCard(fresh);
    };
    for (const part of parts) part.hidden = true;
    this.#cardCancel = restore; // Escape during the screenshot too
    // The reply goes where the menu sends: with Codex installed or listening, the form says "agent", as the menu does.
    const targets = this.#menu.refreshTargets().catch(() => undefined);
    await this.#afterShots; // two captures at once would show the overlay in one another's image
    if (this.#panel !== panel || this.#cardCancel !== restore) return;
    const viewport = currentViewport();
    const now = this.#anchorZone(annotation);
    const zone = now && visiblePart(now, innerWidth, innerHeight);
    const shot = zone && (await this.#shoot(zone, { ...zone, x: zone.x + scrollX, y: zone.y + scrollY } as PageRect, viewport));
    const captured = shot?.ok && shot.type === "captured" ? shot : null;
    await targets;
    if (this.#panel !== panel || this.#cardCancel !== restore) {
      if (captured) void ask({ type: "discard", draftId: captured.draftId });
      return;
    }
    this.#replyDraft = captured?.draftId ?? null;
    // An id of the same shape as a draft's.
    const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[b % 32]).join("");
    let message = { id: captured?.draftId ?? newId(), text: "" };

    const field = new CommentField({
      value: "",
      label: t(this.#menu.codex ? "overlay.replyAgentLabel" : "overlay.replyLabel", { seq: annotation.seq }),
      placeholder: t("overlay.replyPlaceholder"),
      onEnter: () => void submit(),
      onEscape: () => this.#escape(),
    });
    const about = captured
      ? captured.masked > 0 ? [t("overlay.masked")] : []
      : shot ? [t("overlay.captureFailed", { error: shot.ok ? t("common.unexpected") : shot.error }), t("overlay.replyNoImage")] : [t("overlay.replyNotVisible")];
    const hint = el("p", "hint", [...about, t("overlay.enterHint")].join(" "));
    const actions = el("div", "actions");
    const cancel = el("button", "ghost", t("common.cancel"));
    cancel.type = "button";
    cancel.addEventListener("click", (e) => {
      if (e.isTrusted) restore();
    });
    const send = el("button", "primary", t(this.#menu.codex ? "overlay.sendBackAgent" : "overlay.sendBack"));
    send.type = "submit";
    actions.append(cancel, send);
    if (captured) {
      const preview = el("canvas", "preview");
      void drawPng(preview, captured.png, 316, 160).catch(() => preview.remove());
      form.append(preview);
    }
    form.append(field.element, hint, actions);
    const submit = async () => {
      if (send.disabled) return;
      const text = field.value.trim();
      if (!text) return field.focus();
      send.disabled = true;
      // The same text sent again is one message. Corrected, it is another one: the first may be written, its answer lost.
      message = { id: message.text && message.text !== text ? newId() : message.id, text };
      const reply = await ask({ type: "reply", id: annotation.id, turnId: message.id, draftId: captured?.draftId ?? null, resolvedAt: resolution.resolvedAt, text });
      send.disabled = false;
      if (!reply.ok || reply.type !== "state") {
        const failure = t("common.notSaved", { error: reply.ok ? t("common.unexpected") : reply.error });
        if (!form.isConnected) return this.#menu.notify(failure);
        hint.textContent = failure;
        hint.classList.add("error");
        return;
      }
      this.#upsert(reply.note);
      if (this.#panel === panel) this.#closePanel();
      // Answered while the reply was written, or sent twice after a lost connection: the reply is in the thread, and
      // it is not sent again. The person reads the new answer first.
      if (reply.note.resolution) return this.#menu.notify(t("overlay.replyKept"));
      // The reply is kept in the note even if no session takes it: the menu says so and can send it later.
      this.#menu.send(reply.note);
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void submit();
    });
    panel.append(form);
    await field.ready;
    if (form.isConnected) field.focus();
  }

  /** "Compare on the page", in the card of a resolved note: the button, and why it is off. */
  #comparePage(note: NoteView, panel: HTMLElement, png: string, before: () => void): HTMLElement {
    const { annotation, resolution } = note;
    const shot = shotOf(note, png);
    const button = el("button", "ghost", t("overlay.comparePage"));
    button.type = "button";
    const reason = el("p", "hint");
    reason.id = "compare-page-reason";
    button.setAttribute("aria-describedby", reason.id);
    const check = () => {
      reason.textContent = !shot ? t("overlay.compareNoWindow") : this.#anchorZone(annotation) ? "" : t("overlay.compareGone");
      reason.hidden = !reason.textContent;
      button.disabled = !reason.hidden;
      return !button.disabled;
    };
    check();

    const start = async () => {
      if (!check() || !shot) return;
      const { rect, viewport, whole } = shot;
      before();
      const close = () => {
        this.#cardCancel = null;
        this.#compared?.remove();
        // Answered again or reopened meanwhile: the card shows a fix that is no longer the last one.
        const fresh = this.#site.find((n) => n.annotation.id === annotation.id);
        if (fresh && fresh.resolution?.resolvedAt !== resolution?.resolvedAt) return void this.#openCard(fresh);
        if (check()) button.focus();
        else panel.querySelector<HTMLElement>(".panel-bar")?.focus();
      };
      const view = await pageCompare(png, viewport.devicePixelRatio, close).catch(() => null);
      // Meanwhile: card closed, reply started, or a second click.
      if (!view || this.#panel !== panel || this.#cardCancel) return;
      const { image, bar, slider, warning } = view;
      const place = () => {
        const now = this.#anchorZone(annotation);
        image.hidden = !now;
        if (now) {
          const offset = beforeOffset(rect, whole, viewport, { ...now, x: now.x + scrollX, y: now.y + scrollY });
          const snap = (at: number) => `${Math.round(at * devicePixelRatio) / devicePixelRatio}px`;
          image.style.left = snap(now.x + offset.x);
          image.style.top = snap(now.y + offset.y);
        }
        const resized = innerWidth !== viewport.width || devicePixelRatio !== viewport.devicePixelRatio;
        const text = !now ? t("overlay.compareGone") : resized ? t("overlay.compareResized") : "";
        if (warning.textContent !== text) warning.textContent = text; // the same text is not announced again on each scroll
        warning.hidden = !text;
      };
      const mode = this.#mode;
      const shown = { bar: this.#bar.hidden, pins: this.#pins.hidden, active: this.#layer.classList.contains("active") };
      // Moved to a screen of another density, the window can keep its size: no resize then.
      const listening = new AbortController();
      const watchDensity = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
        place();
        watchDensity();
      }, { once: true, signal: listening.signal });
      const remove = () => {
        this.#compared = null;
        listening.abort();
        image.remove();
        bar.remove();
        panel.hidden = false;
        this.#mode = mode;
        this.#bar.hidden = shown.bar;
        this.#pins.hidden = shown.pins;
        this.#layer.classList.toggle("active", shown.active);
      };
      this.#compared = { place, remove };
      this.#cardCancel = close;
      this.#mode = "comparing";
      this.#clearTarget();
      this.#layer.classList.add("active"); // no click reaches the page
      panel.hidden = this.#bar.hidden = this.#pins.hidden = true;
      this.#layer.after(image);
      this.#bar.after(bar);
      place();
      watchDensity();
      slider.focus();
    };
    button.addEventListener("click", (e) => {
      if (e.isTrusted) void start();
    });
    const view = el("div", "compare-page");
    view.append(button, reason);
    return view;
  }

  /** problemText: why the card opens again. */
  async #openCard(note: NoteView, problemText = ""): Promise<void> {
    const { annotation, resolution } = note;
    this.#check([note]);
    this.#renderPins();
    const panel = el("div", "panel card");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", t("overlay.note", { seq: annotation.seq }));
    const head = el("div", "card-head panel-bar");
    const state = stateClass(note);
    const stateTag = el("span", `state ${state}`, stateLabel(state));
    head.append(el("strong", "", t("overlay.note", { seq: annotation.seq })), stateTag);
    const comment = el("p", "card-comment", annotation.comment);
    // A note prepared by Claude Desktop or Claude Code: the person can tell it from their own.
    const author = annotation.author.kind === "agent" ? el("p", "card-author", t("overlay.author", { name: annotation.author.name })) : null;
    const answer = resolution ? el("div", "card-reply") : null;
    if (answer && resolution) {
      answer.append(
        el("strong", "", resolution.author.kind === "agent" ? t("overlay.agentReply", { name: agentName(resolution) }) : t("overlay.resolvedByYou")),
        el("p", "", resolution.reply),
      );
    }
    // The thread, between the comment and the last answer. It opens on its end.
    const thread = note.turns.length > 0 ? el("div", "card-thread") : null;
    if (thread) {
      if (note.omittedTurns > 0) thread.append(el("p", "hint", t("overlay.omittedTurns", { count: note.omittedTurns })));
      for (const { author: by, text } of note.turns) {
        const message = el("div", by.kind === "user" ? "card-reply mine" : "card-reply");
        message.append(el("strong", "", by.kind === "user" ? t("overlay.you") : by.name), el("p", "", text));
        thread.append(message);
      }
      if (answer) thread.append(answer);
    }
    const changes = resolution?.changes ? changesView(resolution.changes) : null;
    const undo = resolution?.changes ? el("div", "card-undo") : null;
    const preview = el("canvas", "preview");
    const shots = el("div", ""); // the preview, or the comparison that takes its place
    shots.append(preview);
    const { anchor } = annotation.mark;
    const target = el("p", "card-target");
    target.append(
      document.createTextNode(anchor.text ? t("overlay.element", { tag: anchor.tag, text: anchor.text }) : anchor.tag),
      el("code", "", anchor.selector),
    );
    const close = el("button", "ghost", t("common.close"));
    close.type = "button";
    close.addEventListener("click", () => this.#closePanel());
    // "Edit": the comment becomes a field; once saved, the card reopens up to date.
    const editButton = resolution || annotation.undoes ? null : el("button", "ghost", t("common.edit"));
    if (editButton) {
      editButton.type = "button";
      editButton.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        disarm();
        const restore = () => {
          this.#cardCancel = null;
          form.replaceWith(comment);
          actions.hidden = false;
        };
        const form = commentForm(note, {
          save: (text, priority) => this.#edit(note, text, priority),
          done: () => {
            this.#cardCancel = null;
            const fresh = this.#notes.find((n) => n.annotation.id === annotation.id);
            if (fresh) void this.#openCard(fresh);
            else this.#closePanel();
          },
          cancel: restore,
        });
        comment.replaceWith(form);
        actions.hidden = true;
        this.#cardCancel = restore;
      });
    }
    // "Delete": a second click confirms; Escape, "Edit" or 5 s without a click cancel.
    const remove = el("button", "ghost danger-text", t("common.delete"));
    remove.type = "button";
    const problem = el("p", "hint error");
    problem.textContent = problemText;
    problem.hidden = !problemText;
    let disarmTimer: ReturnType<typeof setTimeout> | undefined;
    const disarm = () => {
      clearTimeout(disarmTimer);
      remove.classList.remove("confirming");
      remove.textContent = t("common.delete");
    };
    remove.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      problem.hidden = true;
      if (!remove.classList.contains("confirming")) {
        remove.classList.add("confirming");
        remove.textContent = t("overlay.confirmDelete");
        this.#cardCancel = disarm;
        disarmTimer = setTimeout(() => {
          disarm();
          if (this.#cardCancel === disarm) this.#cardCancel = null;
        }, 5000);
        return;
      }
      this.#cardCancel = null;
      disarm();
      remove.disabled = true;
      const error = await this.#clearOne(note);
      remove.disabled = false;
      if (error) say(t("common.notDeleted", { error }), "");
    });
    const toggle = el("button", "ghost", t(resolution ? "common.reopen" : "common.markResolved"));
    toggle.type = "button";
    toggle.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      const error = await this.#setResolved(note, !resolution);
      if (error) {
        toggle.textContent = t("common.notChanged", { error });
        return;
      }
      this.#closePanel();
    });
    // A queued note has no answer from Claude yet, and its resolution goes with it: "Reopen" is enough.
    // A request to undo keeps its text: another one goes from the card of the fix.
    const replyButton = resolution && !note.pending && !annotation.undoes ? el("button", "primary", t("overlay.reply")) : null;
    if (replyButton) {
      replyButton.type = "button";
      replyButton.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        disarm();
        problem.hidden = true;
        void this.#startReply(note, panel, [...(checkBox ? [checkBox] : []), shots, ...(changes ? [changes] : []), ...(undo ? [undo] : []), ...(ticket ? [ticket] : []), target, actions]);
      });
    }
    // Whether the fix shows on the page: a result in the head, the differences under the answer, next to "Reply".
    const checkBox = canCheck(note, this.#site, performance.timeOrigin) ? el("div", "card-check") : null;
    const checkTag = el("span", "");
    const checked = el("div", "");
    checked.setAttribute("aria-live", "polite");
    const showCheck = () => {
      const check = this.#checkOf(note);
      checkTag.hidden = !check;
      checkTag.className = check ? `check-tag check-${check.result}` : "";
      checkTag.textContent = check ? t(CHECK_LABEL[check.result]) : "";
      checked.replaceChildren(...(check ? this.#checkView(check, resolution!) : []));
    };
    if (checkBox) {
      showCheck();
      const again = el("button", "ghost", t("overlay.checkAgain"));
      again.type = "button";
      again.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        this.#check([note]);
        showCheck();
        this.#renderPins();
      });
      const buttons = el("div", "actions");
      buttons.append(...(replyButton ? [replyButton] : []), again);
      checkBox.append(checked, buttons);
    }
    let png: string | null = null;
    const say = (error: string | null, done: string) => {
      problem.textContent = error ?? done;
      problem.classList.toggle("error", error !== null);
      problem.hidden = false;
    };
    const copy = el("button", "ghost", t("copy.button"));
    copy.type = "button";
    copy.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      const { text, error } = await this.#copy([note], "markdown");
      say(error ? text : null, text);
      if (error || resolution) return;
      stateTag.className = "state copied";
      stateTag.textContent = stateLabel("copied");
    });
    const copyImage = el("button", "ghost", t("copy.image"));
    copyImage.type = "button";
    copyImage.hidden = true;
    copyImage.addEventListener("click", async (e) => {
      if (!e.isTrusted || !png) return;
      const error = await copyPng(new Blob([fromBase64(png)], { type: "image/png" }));
      say(error && t("copy.failed", { error }), t("copy.imageDone"));
    });
    const issue = this.#cardIssue = resolution || annotation.undoes ? null : el("button", "ghost", issueLabel(this.#tracker));
    if (issue) {
      issue.type = "button";
      issue.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        disarm();
        problem.hidden = true;
        const restore = () => {
          this.#cardCancel = null;
          form.remove();
          actions.hidden = false;
        };
        const form = issueForm(this.#issue(note), {
          done: (text, changed) => {
            restore();
            if (changed) void this.#openCard(changed, text);
            else say(null, text);
          },
          cancel: restore,
        });
        actions.after(form);
        actions.hidden = true;
        this.#cardCancel = restore;
      });
    }
    // "Undo this change": asks the session that made it. The button goes while a request is open, or once it is done.
    const undoButton = el("button", "ghost", t("overlay.undoChange"));
    undoButton.type = "button";
    undoButton.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      undoButton.disabled = true;
      const reply = await ask({ type: "undo", id: annotation.id, resolvedAt: resolution!.resolvedAt });
      undoButton.disabled = false;
      if (!reply.ok) say(t("overlay.notSent", { error: reply.error }), "");
      else if (reply.type !== "undo") say(t("overlay.notSent", { error: t("common.unexpected") }), "");
      else if (reply.error) say(t("overlay.undoNotSent", { seq: reply.seq, error: reply.error }), "");
      else say(null, t(reply.listening > 0 ? "overlay.sent" : "overlay.sentNotListening", { count: 1, to: reply.to }));
    });
    const showUndo = () => {
      const last = lastUndo(this.#site, note);
      const state = last && undoState(last);
      undo?.replaceChildren(
        ...(last && state ? [el("strong", "", t(UNDO_TEXT[state], { seq: last.annotation.seq, name: agentName(resolution!) }))] : []),
        ...(last?.resolution ? [el("p", "", last.resolution.reply)] : []),
        ...(note.undoable && (!state || state === "refused") ? [undoButton] : []),
      );
    };
    showUndo();
    // A queued note is not with the local program yet, and a request to undo is not work to follow elsewhere.
    const ticket = note.pending || annotation.undoes ? null : ticketView(annotation, {
      // Escape closes the address field first, and a change of the note does not take the card away meanwhile.
      opened: (cancel) => void (this.#cardCancel = cancel),
      closed: (cancel) => {
        if (this.#cardCancel === cancel) this.#cardCancel = null;
      },
      escape: () => this.#escape(),
    });
    const actions = el("div", "actions");
    actions.append(...(replyButton && !checkBox ? [replyButton] : []), copy, copyImage, ...(issue ? [issue] : []), toggle, ...(editButton ? [editButton] : []), remove, close);
    head.append(...(checkBox ? [checkTag] : []), el("span", "grip"));
    panel.append(head, ...(author ? [author] : []), comment, ...(thread ? [thread] : answer ? [answer] : []), ...(checkBox ? [checkBox] : []), shots, ...(changes ? [changes] : []), ...(undo ? [undo] : []), ...(ticket ? [ticket] : []), target, actions, problem);
    this.#openPanel(
      panel,
      () => {
        const { x, y } = this.#pinPosition(annotation);
        return { x: x - 14, y: y - 14, width: 28, height: 28 };
      },
      head,
    );
    this.#cardNote = note;
    this.#showUndo = showUndo;
    this.#showCheck = showCheck;
    if (thread) thread.scrollTop = thread.scrollHeight;
    close.focus();

    await this.#captureAfter([note]);
    const reply = await ask({ type: "thumbnail", id: annotation.id });
    if (reply.ok && reply.type === "thumbnail" && reply.png) {
      png = reply.png;
      copyImage.hidden = false;
      const compared = reply.after ? await compareView(png, reply.after).catch(() => null) : null;
      if (compared) preview.replaceWith(compared);
      else await drawPng(preview, png, 316, 160);
      if (resolution) {
        shots.append(this.#comparePage(note, panel, png, () => {
          disarm();
          this.#cardCancel = null;
          problem.hidden = true;
        }));
      }
    } else preview.remove();
    // Card already closed: the link shows only once, so it waits for the next one.
    if (!answer || resolution?.author.kind !== "agent" || !panel.isConnected) return;
    const rate = await ask({ type: "rate" });
    if (!rate.ok || rate.type !== "rate" || !rate.show) return;
    const link = el("a", "card-rate", t("overlay.rate"));
    link.href = `https://chromewebstore.google.com/detail/${chrome.runtime.id}/reviews`;
    link.target = "_blank";
    link.rel = "noreferrer";
    answer.after(link);
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __markspot: Overlay | undefined;
}

globalThis.__markspot ??= new Overlay();
void globalThis.__markspot.toggle();
