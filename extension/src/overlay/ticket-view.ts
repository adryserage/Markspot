// The ticket part of a note's card. It fills in once the local program has answered, and stays hidden without one
// that knows tickets. What is written on the ticket comes from other people: text only, apart from the thread.

import { t } from "../../../src/core/i18n.ts";
import type { Annotation } from "../../../src/core/model.ts";
import type { TicketView } from "../../../src/core/ticket.ts";
import { ask } from "../messages.ts";
import { CommentField } from "./comment-field.ts";
import { el } from "./menu.ts";

const SERVICES = { github: "GitHub", linear: "Linear" } as const;

interface Card {
  /** The address field is open: cancel closes it. */
  opened(cancel: () => void): void;
  closed(cancel: () => void): void;
  escape(): void;
}

export function ticketView({ id, seq }: Annotation, card: Card): HTMLElement {
  const box = el("div", "card-ticket");
  box.hidden = true;
  const button = (label: string, className: string, onClick: () => void) => {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", (e) => {
      if (e.isTrusted) onClick();
    });
    return node;
  };
  const failure = (error: string) => el("p", "hint error", t("common.notChanged", { error }));

  async function change(request: Parameters<typeof ask>[0], back: () => void): Promise<void> {
    box.inert = true;
    box.append(el("p", "hint", t("ticket.reading")));
    const reply = await ask(request);
    box.inert = false;
    if (reply.ok && reply.type === "ticket" && reply.ticket) return show(reply.ticket);
    back();
    box.append(failure(reply.ok ? t("common.unexpected") : reply.error));
  }

  function edit(ticket: TicketView): void {
    const form = el("form", "");
    const restore = () => {
      card.closed(restore);
      show(ticket);
    };
    const submit = async () => {
      const address = field.value.trim();
      if (!address) return field.focus();
      save.disabled = true;
      const reply = await ask({ type: "linkTicket", id, address });
      save.disabled = false;
      if (reply.ok && reply.type === "ticket" && reply.ticket) {
        card.closed(restore);
        return show(reply.ticket);
      }
      message.replaceChildren(failure(reply.ok ? t("common.unexpected") : reply.error));
      field.focus();
    };
    const field = new CommentField({ value: "", label: t("ticket.address", { seq }), placeholder: t("ticket.placeholder"), onEnter: () => void submit(), onEscape: () => card.escape() });
    const message = el("div", "");
    const save = el("button", "primary", t("ticket.save"));
    save.type = "submit";
    const actions = el("div", "actions");
    actions.append(button(t("common.cancel"), "ghost", restore), save);
    form.append(field.element, message, actions);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void submit();
    });
    box.replaceChildren(form);
    card.opened(restore);
    void field.ready.then(() => form.isConnected && field.focus());
  }

  function show(ticket: TicketView): void {
    box.hidden = false;
    const { link } = ticket;
    if (!link) {
      box.replaceChildren(button(t("ticket.link"), "ghost", () => edit(ticket)));
      return;
    }
    const line = el("p", "");
    const anchor = el("a", "", link.label);
    anchor.href = link.url;
    anchor.target = "_blank";
    anchor.rel = "noreferrer";
    line.append(anchor, ...(ticket.state === "unknown" ? [] : [` (${t(`ticket.state.${ticket.state}`)})`]));
    box.replaceChildren(line);
    if (ticket.sent !== "none") box.append(el("p", "ticket-sent", t(`ticket.sent.${ticket.sent}`)));
    if (ticket.error) box.append(el("p", "hint error", t(`ticket.error.${ticket.error}`, { service: SERVICES[link.service] })));
    if (ticket.comments.length > 0) {
      const comments = el("div", "ticket-comments");
      comments.append(el("strong", "", t("ticket.name")));
      for (const { author, text } of ticket.comments) comments.append(el("p", "", t("ticket.comment", { author, text })));
      box.append(comments);
    }
    if (!link.here) box.append(el("p", "hint", t("ticket.elsewhere")));
    // A page without a site (file:) has no choice to keep.
    if (location.origin !== "null") {
      const choice = el("label", "ticket-sync");
      const input = el("input", "");
      input.type = "checkbox";
      input.checked = ticket.sync;
      input.addEventListener("change", (e) => {
        if (!e.isTrusted) return void (input.checked = ticket.sync);
        void change({ type: "setTicketSync", id, on: input.checked }, () => show(ticket));
      });
      choice.append(input, t("ticket.sync"));
      box.append(choice, el("p", "hint", t("ticket.warning")));
    }
    const actions = el("div", "actions");
    if (!link.here) actions.append(button(t("ticket.here"), "ghost", () => void change({ type: "linkTicket", id, address: link.url }, () => show(ticket))));
    actions.append(button(t("ticket.unlink"), "ghost", () => void change({ type: "linkTicket", id, address: null }, () => show(ticket))));
    box.append(actions);
  }

  void ask({ type: "ticket", id }).then((reply) => {
    if (reply.ok && reply.type === "ticket" && reply.ticket) show(reply.ticket);
  });
  return box;
}
