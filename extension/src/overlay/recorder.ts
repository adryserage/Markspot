// Records what the person does in the page, from "Record the steps" to "Stop": clicks, fields filled in,
// choices, Enter, Escape, forms sent and pages opened. Outside a recording, no listener is there.
// What is typed is never read: neither the value of a field, nor event.data, nor any other key.

import { STEPS_MAX, cleanRecording, cleanStepUrl, type RecordedStep, type StepField } from "../../../src/core/steps.ts";
import { actedOn, describeTarget, isField } from "./locator.ts";

/** Between two pages: the first one only redirects. */
const REDIRECT_MS = 1000;
/** Between Enter and the click that the browser makes of it on the button. */
const ENTER_CLICK_MS = 500;
/** Between a click or Enter and the form that it sends. */
const SUBMIT_MS = 1000;

const isShown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.offsetWidth > 1 && element.offsetHeight > 1;

/** The first option one can choose, without looking at the chosen one. An empty value is a "Choose…". */
function firstOption({ options }: HTMLSelectElement): number {
  const free = [...options].filter((option) => !option.matches(":disabled"));
  return Math.max(0, (free.find((option) => option.value !== "") ?? free[0])?.index ?? 0);
}

export class Recorder {
  #steps: RecordedStep[];
  readonly #host: Element;
  /** full: no step is added any more, only until may change. */
  readonly #onChange: (steps: RecordedStep[], full: boolean) => void;
  readonly #listeners = new AbortController();
  /** The element of the last step, in this page. */
  #last: Element | null = null;
  #enterAt = -Infinity;
  #actedAt = -Infinity;
  /** The hidden field of the label just clicked: the browser clicks it too. */
  #unseen: Element | null = null;
  #full = false;
  /** When the person went on after the last step that is kept: what the page sends from then on is not its doing. */
  until: number | undefined;

  /** steps: those of the pages before this one. host: Markspot's own element. */
  constructor(host: Element, steps: RecordedStep[], onChange: (steps: RecordedStep[], full: boolean) => void) {
    this.#host = host;
    this.#steps = steps;
    this.#onChange = onChange;
  }

  /** Listens to the page, whose address is the first step. */
  start(): void {
    const options = { capture: true, passive: true, signal: this.#listeners.signal };
    const listen = <K extends keyof WindowEventMap>(type: K, handle: (event: WindowEventMap[K]) => void) =>
      addEventListener(type, (event) => {
        if (event.isTrusted && event.target !== this.#host) handle(event);
      }, options);
    listen("click", (e) => this.#onClick(e));
    listen("input", (e) => this.#onInput(e));
    listen("keydown", (e) => this.#onKey(e));
    listen("submit", (e) => this.#onSubmit(e));
    navigation?.addEventListener("currententrychange", () => this.#onAddress(), { signal: this.#listeners.signal });
    // A page that comes back from the browser's memory is older than the last step.
    const now = performance.timeOrigin + performance.now();
    this.#open(performance.timeOrigin > (this.#steps.at(-1)?.at ?? Infinity) ? performance.timeOrigin : now);
  }

  stop(): RecordedStep[] {
    this.#listeners.abort();
    return this.#steps;
  }

  #add(step: RecordedStep, element: Element | null): void {
    if (this.#listeners.signal.aborted) return;
    if (this.#full) {
      // Enter in an area may be older than the last step.
      if (step.at > this.#steps.at(-1)!.at) this.until = Math.min(step.at, this.until ?? Infinity);
      return;
    }
    // Enter in an area is known a moment later: it goes before what it caused.
    let place = this.#steps.length;
    while (place > 1 && this.#steps[place - 1]!.at > step.at) place--;
    if (place === this.#steps.length) this.#last = element;
    this.#change(this.#steps.toSpliced(place, 0, step));
  }

  #change(steps: RecordedStep[]): void {
    this.#steps = cleanRecording(steps);
    this.#full = this.#steps.length >= STEPS_MAX;
    this.#onChange(this.#steps, this.#full);
  }

  #open(at: number): void {
    if (this.#full) return; // most often what the last step does
    const last = this.#steps.at(-1);
    const step: RecordedStep = { kind: "open", url: location.href, at };
    // The address of the start stays: the test begins there.
    if (last?.kind === "open" && this.#steps.length > 1 && at - last.at < REDIRECT_MS) {
      this.#last = null;
      this.#change([...this.#steps.slice(0, -1), step]);
    } else this.#add(step, null);
  }

  #onAddress(): void {
    const before = this.#steps.findLast((step) => step.kind === "open");
    // Another query alone (a search as one types) is the same page.
    if (before && cleanStepUrl(before.url, false) === cleanStepUrl(location.href, false)) return;
    this.#open(performance.timeOrigin + performance.now());
  }

  #onClick(event: MouseEvent): void {
    if (event.detail === 0 && event.timeStamp - this.#enterAt < ENTER_CLICK_MS) return;
    this.#actedAt = event.timeStamp;
    const element = actedOn(event.target);
    if (!element) return;
    if (element === this.#unseen) {
      this.#unseen = null;
      return;
    }
    this.#unseen = null;
    if (element instanceof HTMLLabelElement && element.control) {
      // The browser clicks the field next: that click is the step, unless a test could not make it.
      if (isShown(element.control)) return;
      this.#unseen = element.control;
    }
    // A choice in a list is its own step; a click in a field just filled in adds nothing.
    if (element.localName === "select" || (element === this.#last && ["fill", "select"].includes(this.#steps.at(-1)?.kind ?? ""))) return;
    this.#act({ kind: "click" }, element, event);
  }

  #onInput(event: Event): void {
    const element = actedOn(event.target);
    if (!element || !isField(element) || ["checkbox", "radio"].includes((element as HTMLInputElement).type)) return;
    this.#actedAt = -Infinity;
    const last = this.#last === element ? this.#steps.at(-1) : undefined;
    const kind = element instanceof HTMLSelectElement ? "select" : "fill";
    if (last?.kind === kind) return;
    // The click only put the cursor there.
    if (last?.kind === "click" && !this.#full) this.#steps = this.#steps.slice(0, -1);
    if (element instanceof HTMLSelectElement) this.#act({ kind: "select", option: firstOption(element) }, element, event);
    // Only the types that need another value than "TODO" are kept (cleanSteps).
    else this.#act({ kind: "fill", ...(element instanceof HTMLInputElement ? { field: element.type as StepField } : {}) }, element, event);
  }

  #onKey(event: KeyboardEvent): void {
    const { key } = event;
    if ((key !== "Enter" && key !== "Escape") || event.repeat || event.isComposing) return;
    const element = actedOn(event.target);
    if (key === "Enter") {
      if (element instanceof HTMLSelectElement) return; // it opens or closes the list
      this.#enterAt = this.#actedAt = event.timeStamp;
    }
    const target = element === document.body || element === document.documentElement ? null : element;
    const press = () => this.#act({ kind: "press", key }, target, event);
    if (key === "Escape" || !target || !(target.localName === "textarea" || (target instanceof HTMLElement && target.isContentEditable))) return press();
    // In an area of several lines, Enter is typing, unless the page does something with it.
    const described = target;
    setTimeout(() => {
      if (event.defaultPrevented) this.#act({ kind: "press", key }, described, event);
    });
  }

  #onSubmit(event: SubmitEvent): void {
    if (this.#full) return; // the last step sends it, or a click or Enter that already set until
    if (event.timeStamp - this.#actedAt < SUBMIT_MS) return;
    this.#add({ kind: "submit", at: performance.timeOrigin + event.timeStamp }, null);
  }

  /** Described now: the page has not reacted yet. */
  #act(action: { kind: "click" } | { kind: "fill"; field?: StepField } | { kind: "select"; option: number } | { kind: "press"; key: "Enter" | "Escape" }, element: Element | null, event: Event): void {
    const { name, locator } = element ? describeTarget(element) : { name: "", locator: null };
    this.#add({ ...action, ...(name ? { name } : {}), ...(locator ? { locator } : {}), at: performance.timeOrigin + event.timeStamp }, element);
  }
}
