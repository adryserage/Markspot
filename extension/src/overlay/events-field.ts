// The page's errors and failed requests in the "New note" box: a count, the list where each line can
// be removed, "Attach to the note", and the choice to add the failed responses, which are
// read only then. The texts come from the page: placed with textContent only.

import { t } from "../../../src/core/i18n.ts";
import { describePageEvent, isLocalHost, withExcerpts, type PageEvent } from "../../../src/core/page-events.ts";
import type { OverlayReply } from "../messages.ts";

function removeButton(text: string, remove: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost";
  button.textContent = text;
  button.addEventListener("click", (e) => {
    if (e.isTrusted) remove();
  });
  return button;
}

/** One line of a list, with the button that takes it out. */
export function removableRow(line: string, onRemove: () => void): HTMLLIElement {
  const row = document.createElement("li");
  const text = document.createElement("code");
  text.textContent = line;
  row.append(text, removeButton(t("overlay.removeEvent"), onRemove));
  return row;
}

export class EventsField {
  readonly element = document.createElement("div");
  readonly #attach = document.createElement("input");
  #events: PageEvent[];
  /** The excerpts on screen, by event: what leaves with the note. */
  readonly #excerpts = new Map<PageEvent, { text: string; row: HTMLElement }>();

  /** readExcerpts: the same events, with the excerpts of those whose numbers it is given. onRemove: the button that had the focus has just left. */
  constructor(reply: OverlayReply, readExcerpts: (ids: number[]) => Promise<OverlayReply>, onRemove: () => void) {
    const read = reply.ok && reply.type === "events" ? reply : null;
    this.#events = read?.events ?? [];
    this.element.className = "events";
    const since = document.createElement("p");
    since.className = "hint";
    since.textContent = t(!read ? "overlay.eventsUnread" : read.fromLoad ? "overlay.eventsSinceLoad" : "overlay.eventsSinceStart");
    if (!read) {
      this.element.append(since);
      return;
    }

    const details = document.createElement("details");
    const count = document.createElement("summary");
    const list = document.createElement("ul");
    details.append(count, list);
    const label = document.createElement("label");
    this.#attach.type = "checkbox";
    this.#attach.checked = isLocalHost(location.hostname);
    label.append(this.#attach, t("overlay.attachEvents"));
    const excerptLabel = document.createElement("label");
    const wanted = document.createElement("input");
    wanted.type = "checkbox";
    wanted.disabled = !this.#attach.checked;
    excerptLabel.append(wanted, t("overlay.attachExcerpts"));
    const problem = document.createElement("p");
    problem.className = "hint";
    problem.setAttribute("role", "status");
    const update = () => {
      const errors = this.#events.filter((event) => event.kind === "console").length;
      count.textContent = `${t("overlay.errors", { count: errors })}, ${t("overlay.requests", { count: this.#events.length - errors })}`;
      label.hidden = list.hidden = this.#events.length === 0;
      excerptLabel.hidden = problem.hidden = !this.#events.some((event) => event.kind === "request" && event.status !== null && event.status >= 400);
    };
    const rows = new Map<PageEvent, HTMLElement>();
    for (const event of this.#events) {
      const row = removableRow(describePageEvent(event, location.href, t("overlay.requestFailed")), () => {
        this.#events = this.#events.filter((other) => other !== event);
        this.#excerpts.delete(event);
        row.remove();
        update();
        onRemove();
      });
      rows.set(event, row);
      list.append(row);
    }

    /** Removed by the person: they do not come back in this box. */
    const refused = new Set<PageEvent>();
    /** The last change of the choice: the reply to an earlier one is ignored. */
    let change = 0;
    const clear = () => {
      change++;
      wanted.checked = false;
      problem.textContent = "";
      for (const { row } of this.#excerpts.values()) row.remove();
      this.#excerpts.clear();
    };
    const show = (event: PageEvent, text: string) => {
      const row = document.createElement("div");
      row.className = "excerpt";
      const code = document.createElement("code");
      code.textContent = text;
      row.append(code, removeButton(t("overlay.removeExcerpt"), () => {
        refused.add(event);
        this.#excerpts.delete(event);
        row.remove();
        onRemove();
      }));
      rows.get(event)!.append(row);
      this.#excerpts.set(event, { text, row });
    };
    // Not "change": the browser marks it as trusted even after a click() by a script.
    wanted.addEventListener("click", async (e) => {
      if (!e.isTrusted) {
        e.preventDefault();
        return;
      }
      if (!wanted.checked) {
        clear();
        return;
      }
      const mine = ++change;
      // Only the requests still in the box: the response of one that was removed is not read.
      const reply = await readExcerpts(read.events.flatMap((event) => (event.kind === "request" && event.id !== undefined && this.#events.includes(event) && !refused.has(event) ? [event.id] : [])));
      if (mine !== change) return;
      const answer = reply.ok && reply.type === "events" ? reply.events : null;
      // All the events of the box, the removed ones too: two that look the same must stay two.
      for (const [i, event] of withExcerpts(read.events, answer ?? []).entries()) {
        const shown = read.events[i]!;
        if (event.kind === "request" && event.excerpt && this.#events.includes(shown) && !refused.has(shown)) show(shown, event.excerpt);
      }
      if (this.#excerpts.size > 0) details.open = true;
      else problem.textContent = t(answer ? "overlay.noExcerpt" : "overlay.excerptsUnread");
    });
    this.#attach.addEventListener("change", () => {
      wanted.disabled = !this.#attach.checked;
      if (wanted.disabled) clear();
    });
    update();
    this.element.append(details, label, excerptLabel, problem, since);
  }

  get attached(): PageEvent[] {
    if (!this.#attach.checked) return [];
    return this.#events.map((event) => {
      const excerpt = this.#excerpts.get(event);
      return excerpt && event.kind === "request" ? { ...event, excerpt: excerpt.text } : event;
    });
  }
}
