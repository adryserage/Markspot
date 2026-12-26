// The page's errors and failed requests in the "New note" box: a count, the list where each line can
// be removed, and "Attach to the note". The texts come from the page: placed with textContent only.

import { t } from "../../../src/core/i18n.ts";
import { describePageEvent, isLocalHost, type PageEvent } from "../../../src/core/page-events.ts";
import type { OverlayReply } from "../messages.ts";

export class EventsField {
  readonly element = document.createElement("div");
  readonly #attach = document.createElement("input");
  #events: PageEvent[];

  /** onRemove: the button that had the focus has just left. */
  constructor(reply: OverlayReply, onRemove: () => void) {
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
    const update = () => {
      const errors = this.#events.filter((event) => event.kind === "console").length;
      count.textContent = `${t("overlay.errors", { count: errors })}, ${t("overlay.requests", { count: this.#events.length - errors })}`;
      label.hidden = list.hidden = this.#events.length === 0;
    };
    for (const event of this.#events) {
      const row = document.createElement("li");
      const text = document.createElement("code");
      text.textContent = describePageEvent(event, location.href, t("overlay.requestFailed"));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ghost";
      remove.textContent = t("overlay.removeEvent");
      remove.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        this.#events = this.#events.filter((other) => other !== event);
        row.remove();
        update();
        onRemove();
      });
      row.append(text, remove);
      list.append(row);
    }
    update();
    this.element.append(details, label, since);
  }

  get attached(): PageEvent[] {
    return this.#attach.checked ? this.#events : [];
  }
}
