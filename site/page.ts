// What moves on the website: the pause and copy buttons, and the simulated Markspot of the landing page.

type Key = "typo" | "tilt" | "faint";
interface Texts {
  mistakes: Record<Key, { name: string; comment: string; log: string[]; reply: string }>;
  note: string;
  send: string;
  cancel: string;
  mark: string;
  resolved: string;
  reply: string;
  steps: string[];
  left: [string, string];
  done: string;
  fields: string[];
}

const still = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, still.matches ? 0 : ms));

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

for (const button of document.querySelectorAll<HTMLButtonElement>(".copy")) {
  const label = button.textContent;
  button.addEventListener("click", async () => {
    const source = document.getElementById(button.dataset["copy"] ?? "");
    if (!source) return;
    try {
      await navigator.clipboard.writeText(source.textContent ?? "");
      button.textContent = button.dataset["done"] ?? label;
      setTimeout(() => (button.textContent = label), 2000);
    } catch {
      getSelection()?.selectAllChildren(source); // the browser refused: the text is ready for Ctrl+C
    }
  });
}

// An animated GIF has no pause of its own: a canvas keeps its picture while it is stopped.
for (const button of document.querySelectorAll<HTMLButtonElement>(".pause")) {
  const image = button.parentElement?.querySelector("img");
  if (!image) continue;
  const label = button.textContent ?? "";
  let canvas: HTMLCanvasElement | null = null;
  const toggle = () => {
    if (canvas) {
      canvas.remove();
      canvas = null;
    } else {
      canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d")?.drawImage(image, 0, 0);
      image.after(canvas);
    }
    button.textContent = canvas ? (button.dataset["play"] ?? "") : label;
  };
  const ready = () => {
    button.hidden = false;
    if (still.matches) toggle();
  };
  button.addEventListener("click", toggle);
  if (image.complete && image.naturalWidth) ready();
  else image.addEventListener("load", ready, { once: true });
}

// On a small screen, the list of guides would push the text a whole screen down.
if (matchMedia("(max-width: 860px)").matches) document.querySelector(".guides details")?.removeAttribute("open");

const data = document.getElementById("texts")?.textContent;
const field = document.querySelector<HTMLElement>(".field");
const inspector = document.querySelector<HTMLElement>(".inspector");
if (data && field && inspector) simulate(JSON.parse(data) as Texts, field, inspector);

/** Relative luminance and contrast of WCAG 2. */
function contrast(a: string, b: string): number {
  const light = (color: string) => {
    const [r = 0, g = 0, blue = 0] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const c = Number(v) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function simulate(texts: Texts, field: HTMLElement, inspector: HTMLElement): void {
  const invite = inspector.querySelector(".invite")!;
  const carried = inspector.querySelector(".carried")!;
  const log = inspector.querySelector(".log")!;
  const count = inspector.querySelector(".count strong")!;
  const countLabel = inspector.querySelector(".count span")!;
  const fixAll = inspector.querySelector<HTMLButtonElement>(".fix")!;
  const layer = make("div", "layer");
  const hover = make("div", "hover");
  field.append(hover, layer);
  inspector.hidden = false;

  const spots = [...field.querySelectorAll<HTMLElement>("[data-mistake]")].map((element, index) => {
    const key = element.dataset["mistake"] as Key;
    const right = element.textContent ?? "";
    const frame = make("div", "frame");
    const pin = make("button", "pin", String(index + 1));
    pin.type = "button";
    pin.setAttribute("aria-label", `${texts.mark} ${index + 1}`);
    layer.append(frame, pin);
    if (key === "typo") element.textContent = element.dataset["bad"] ?? right;
    element.classList.add("bad");
    return { key, element, right, frame, pin, fixed: false };
  });
  type Spot = (typeof spots)[number];
  let open: { card: HTMLElement; spot: Spot } | null = null;
  let busy = false;
  /** "Fix them for me" runs: until it ends, the pins and the cards wait. */
  let auto = false;

  const place = (box: HTMLElement, target: Element, margin: number) => {
    const from = field.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    box.style.translate = `${to.left - from.left - margin}px ${to.top - from.top - margin}px`;
    box.style.width = `${to.width + 2 * margin}px`;
    box.style.height = `${to.height + 2 * margin}px`;
  };
  const layout = () => {
    for (const { frame, pin, element } of spots) {
      place(frame, element, 6);
      pin.style.translate = frame.style.translate;
    }
    if (open) placeCard(open.card, open.spot);
  };
  const placeCard = (card: HTMLElement, spot: Spot) => {
    const from = field.getBoundingClientRect();
    const to = spot.frame.getBoundingClientRect();
    const x = Math.max(12, Math.min(to.left - from.left + 24, from.width - card.offsetWidth - 12));
    const below = to.bottom - from.top + 14;
    const y = below + card.offsetHeight < from.height ? below : Math.max(12, to.top - from.top - card.offsetHeight - 14);
    card.style.translate = `${x}px ${y}px`;
  };

  /** Shows what a note on this element would carry, read from the page itself. */
  const inspect = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const ground = [element, element.parentElement, field].find((e) => e && getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)")!;
    const spot = spots.find((s) => s.element === element);
    const name = element.tagName.toLowerCase();
    const values = [
      `<${name}>`,
      spot ? texts.mistakes[spot.key].name : element.id ? `#${element.id}` : `${name}${element.classList.length ? `.${element.classList[0]}` : ""}`,
      (element.textContent ?? "").trim().slice(0, 34),
      `${style.fontWeight} ${Math.round(parseFloat(style.fontSize))}px`,
      style.color,
      `${contrast(style.color, getComputedStyle(ground).backgroundColor).toFixed(1)}:1`,
      `${Math.round(box.width)} × ${Math.round(box.height)}`,
    ];
    carried.replaceChildren(
      ...values.map((value, i) => {
        const row = make("div");
        row.append(make("dt", "", texts.fields[i]), make("dd", "", value));
        return row;
      }),
    );
  };

  const close = (focus = true) => {
    if (!open) return;
    open.card.remove();
    if (focus) open.spot.pin.focus({ preventScroll: true });
    open = null;
  };

  const openCard = async (spot: Spot, byHand: boolean) => {
    close(false);
    inspect(spot.element);
    const mistake = texts.mistakes[spot.key];
    const card = make("div", `card${spot.fixed ? " ok" : ""}`);
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", spot.fixed ? texts.resolved : texts.note);
    const comment = make("p", "comment", mistake.comment);
    card.append(make("strong", "", spot.fixed ? texts.resolved : texts.note), comment);
    const actions = make("p", "actions");
    const cancel = make("button", "", spot.fixed ? "OK" : texts.cancel);
    cancel.addEventListener("click", () => close());
    actions.append(cancel);
    actions.hidden = auto;
    if (spot.fixed) card.append(make("b", "", texts.reply), make("p", "", mistake.reply));
    else {
      const send = make("button", "send", texts.send);
      send.addEventListener("click", () => void work(spot, card, comment));
      actions.append(send);
    }
    card.append(actions);
    layer.append(card);
    open = { card, spot };
    placeCard(card, spot);
    if (byHand) (card.querySelector<HTMLElement>(".send") ?? cancel).focus({ preventScroll: true });
    if (!spot.fixed && !still.matches) {
      // The space of the whole comment is kept, so the card does not grow under the pointer.
      const typed = make("span");
      const rest = make("span", "rest");
      comment.replaceChildren(typed, rest);
      for (let i = 0; i <= mistake.comment.length; i++) {
        typed.textContent = mistake.comment.slice(0, i);
        rest.textContent = mistake.comment.slice(i);
        await wait(18);
        if (!card.isConnected || card.classList.contains("sent")) break;
      }
      comment.textContent = mistake.comment;
    }
  };

  /** The scripted answer: the steps in the card, the changed lines in the panel, then the mistake heals. */
  const work = async (spot: Spot, card: HTMLElement, comment: HTMLElement) => {
    if (busy) return;
    busy = true;
    fixAll.disabled = true;
    const mistake = texts.mistakes[spot.key];
    card.classList.add("sent");
    comment.textContent = mistake.comment;
    card.querySelector(".actions")?.remove();
    const steps = make("ul", "steps");
    card.append(steps);
    placeCard(card, spot);
    log.replaceChildren();
    for (const [i, step] of texts.steps.entries()) {
      steps.append(make("li", "", step));
      log.append(make("li", "", step));
      placeCard(card, spot);
      await wait(480);
      if (i === 1) {
        for (const line of mistake.log) log.append(make("li", line.startsWith("-") ? "minus" : line.startsWith("+") ? "plus" : "file", line));
        await heal(spot);
      }
    }
    spot.fixed = true;
    spot.frame.classList.add("ok");
    spot.pin.classList.add("ok");
    spot.pin.setAttribute("aria-label", `${texts.resolved} ${spot.pin.textContent}`);
    const left = spots.filter((s) => !s.fixed).length;
    showCount(left);
    busy = false;
    fixAll.disabled = auto;
    layout();
    if (card.isConnected) await openCard(spot, card.contains(document.activeElement) || document.activeElement === document.body);
    else inspect(spot.element);
    if (!left) {
      invite.textContent = texts.done;
      fixAll.replaceWith(Object.assign(document.querySelector<HTMLElement>(".field .button")!.cloneNode(true) as HTMLElement, { className: "button" }));
      field.parentElement?.classList.add("healed");
    }
  };

  const heal = async (spot: Spot) => {
    const { element, right } = spot;
    if (spot.key === "typo" && !still.matches) {
      // The two swapped letters jump over each other to their place.
      const wrong = element.textContent ?? "";
      const letters = [...wrong].map((letter) => make("span", "letter", letter));
      element.replaceChildren(...letters);
      const at = [...right].findIndex((letter, i) => letter !== wrong[i]);
      const [a, b] = [letters[at], letters[at + 1]];
      if (a && b) {
        const move = (letter: HTMLElement, x: number, y: number) =>
          letter.animate([{ translate: "0 0" }, { translate: `${x / 2}px ${y}em` }, { translate: `${x}px 0` }], { duration: 620, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }).finished;
        await Promise.all([move(a, b.offsetWidth, -0.55), move(b, -a.offsetWidth, 0.4)]);
      }
    }
    if (spot.key === "typo") element.textContent = right;
    element.classList.remove("bad");
    await wait(520);
    layout();
  };

  const showCount = (left: number) => {
    count.textContent = String(left);
    countLabel.textContent = texts.left[left === 1 ? 1 : 0];
  };

  for (const spot of spots) {
    const start = () => !busy && !auto && void openCard(spot, true);
    spot.pin.addEventListener("click", start);
    // The link keeps its job: only its pin opens a note.
    if (spot.element.tagName !== "A") spot.element.addEventListener("click", start);
  }
  field.addEventListener("keydown", (event) => event.key === "Escape" && !busy && !auto && close());
  fixAll.addEventListener("click", async () => {
    if (auto || busy) return;
    auto = fixAll.disabled = true;
    for (const spot of spots.filter((s) => !s.fixed)) {
      await openCard(spot, false);
      await wait(350);
      if (open) await work(spot, open.card, open.card.querySelector<HTMLElement>(".comment")!);
      await wait(700);
    }
    auto = false;
    close(false);
    // The button that had the focus is gone: the link in its place takes it.
    if (document.activeElement === document.body) inspector.querySelector<HTMLElement>(".count .button")?.focus({ preventScroll: true });
  });
  field.addEventListener("pointermove", ({ target }) => {
    const element = target instanceof HTMLElement && !layer.contains(target) ? target.closest<HTMLElement>("[data-mistake], h1, p, a") : null;
    hover.classList.toggle("on", !!element);
    if (!element || open) return;
    place(hover, element, 3);
    hover.dataset["name"] = element.tagName.toLowerCase();
    inspect(element);
  });
  field.addEventListener("pointerleave", () => hover.classList.remove("on"));

  showCount(spots.length);
  inspect(spots[0]!.element);
  new ResizeObserver(layout).observe(field);
  void document.fonts.ready.then(layout);
}
