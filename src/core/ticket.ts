// The ticket of a note: a GitHub or Linear issue the person linked to it. Pure: no network, no file.
// Its comments are written by others. They are shown in the card, and never join the thread that Claude reads.

import { redactText } from "./model.ts";

interface TicketAddress {
  /** Without a slug, a query or a fragment: rebuilt from what was read, never the pasted text. */
  url: string;
  /** What the card shows: owner/repo#42, or ABC-123. */
  label: string;
}
export type Ticket = TicketAddress & ({ service: "github"; owner: string; repo: string; number: number } | { service: "linear"; workspace: string; key: string });

const GITHUB = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_-]{0,99})\/([A-Za-z0-9._-]{1,100})\/issues\/([1-9]\d{0,8})\/?(?:[?#]\S*)?$/;
const LINEAR = /^https:\/\/linear\.app\/([A-Za-z0-9][A-Za-z0-9_-]{0,99})\/issue\/([A-Za-z][A-Za-z0-9]{0,19}-[1-9]\d{0,8})(?:\/[^\s/?#]*)?\/?(?:[?#]\S*)?$/;

/** The issue at this address, or null for anything else: another host, a pull request, a list. */
export function parseTicket(text: string): Ticket | null {
  const github = GITHUB.exec(text.trim());
  if (github) {
    const [, owner, repo, number] = github as unknown as [string, string, string, string];
    if (repo === "." || repo === "..") return null;
    return { service: "github", owner, repo, number: Number(number), url: `https://github.com/${owner}/${repo}/issues/${number}`, label: `${owner}/${repo}#${number}` };
  }
  const linear = LINEAR.exec(text.trim());
  if (!linear) return null;
  const [workspace, key] = [linear[1]!, linear[2]!.toUpperCase()];
  return { service: "linear", workspace, key, url: `https://linear.app/${workspace}/issue/${key}`, label: key };
}

/** GitHub refuses a comment over 65,536 characters. */
const REPLY_ON_TICKET = 60_000;

/**
 * The comment added to the ticket: who answered and the answer, without its secrets. All of it is in a block of
 * code, whose fence is longer than any in the text: no mention, link or image of the answer works there.
 */
export function ticketComment(author: { kind: "user" | "agent"; name: string }, reply: string): string {
  // The person's own name on this computer is only "local".
  const whole = redactText(author.kind === "agent" ? `${author.name.replace(/\s+/g, " ")}: ${reply}` : reply);
  // A ticket that refuses it would never get the answer. The whole text stays in the note.
  const text = whole.length > REPLY_ON_TICKET ? `${whole.slice(0, REPLY_ON_TICKET).replace(/[\uD800-\uDBFF]$/, "")}\n[…] The answer is too long for a comment: the rest is in the note.` : whole;
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export const TICKET_ERRORS = ["offline", "denied", "notFound", "noTool", "noLogin", "noKey", "rateLimited", "tooMany", "otherAccount", "failed"] as const;
export type TicketError = (typeof TICKET_ERRORS)[number];

export interface TicketComment { author: string; at: string; text: string }

/** What the card shows of the ticket. */
export interface TicketView {
  /** here: made on this computer. A link made on another one is shown, and followed once the person says so here too. */
  link: { service: Ticket["service"]; url: string; label: string; here: boolean } | null;
  /** The person turned the sync on for this site, on this computer. */
  sync: boolean;
  state: "open" | "closed" | "unknown";
  /**
   * The answer of the note on the ticket. waiting: not there yet. before: resolved before the link or the choice of
   * the site, or put back after the note was reopened, so it stays here. unsigned: not written by one of the person's computers, so it stays here too.
   */
  sent: "none" | "waiting" | "added" | "before" | "unsigned";
  /** The last ones, oldest first, without those Markspot added. */
  comments: TicketComment[];
  error: TicketError | null;
}
