// The tickets linked to the notes: the only file of the local program that talks to GitHub or Linear.
//
// Nothing starts, neither gh, nor the keychain, nor a request, for a note whose site is not turned on. An answer
// goes once: the try is first reserved in the note's folder (TicketFiles.claim), then the ticket is searched for
// that answer, then it is added. A failure that may have added it keeps the reservation: the next try, once it is
// stale, searches again. The choices of the person are read again right before each request, because a keychain can
// wait for a password in between. Nothing read on a ticket is written to the disk, and nothing a program or a
// service says about a failure leaves this file: only one of TICKET_ERRORS does.

import * as z from "zod/v4";
import { cutText, type AnnotationId, type IsoTime, type Thread } from "../core/model.ts";
import { parseTicket, ticketComment, type Ticket, type TicketComment, type TicketError, type TicketView } from "../core/ticket.ts";
import { STALE_CLAIM_MS, type ThreadReader, type TicketFiles, type TicketLink } from "../store/store.ts";
import type { Keychain } from "./keychain.ts";
import { findProgram, type Computer, type RunProgram } from "./program.ts";
import { anySite, setSite, siteSince } from "./ticket-sites.ts";

const TIMEOUT_MS = 20_000;
/** A ticket is read once in this time, whatever the number of cards opened. */
const READ_EVERY_MS = 60_000;
const COMMENTS_PER_PAGE = 100;
/** How far an answer is searched among the comments. */
const MAX_PAGES = 10;
/** The clock of this computer and the one of the service can differ. */
const CLOCK_MARGIN_MS = 24 * 60 * 60_000;
const SHOWN_COMMENTS = 3;
const SHOWN_CHARS = 500;

/** The site of an address; null for a page without one (file:). */
function siteOf(url: string): string | null {
  try {
    const { origin, protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? origin : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ services

/** sure: the request surely changed nothing on the ticket. */
class Failure extends Error {
  readonly kind: TicketError;
  readonly sure: boolean;
  readonly waitMs: number;
  constructor(kind: TicketError, sure: boolean, waitMs = 0) {
    super(kind);
    this.kind = kind;
    this.sure = sure;
    this.waitMs = waitMs;
  }
}

/** The person turned the sync off, or changed the link or the note, before the request left. */
class Stopped extends Error {}

/** Throws if the request that follows must not leave. Called right before it, after any wait. */
type Check = () => Promise<void>;

interface Page {
  /** What a new comment is attached to. */
  target: string;
  /** The account of this computer on the service. */
  viewer: string;
  closed: boolean;
  /** Newest first. account: who wrote it. mark: the answer it says it is. sure: nobody but Markspot can have put this mark there. */
  comments: (TicketComment & { account: string | null; mark: string | null; sure: boolean })[];
  /** To read the page before; null: this is the first one. */
  older: string | null;
}

interface Service {
  read(ticket: Ticket, before: string | null, check: Check): Promise<Page>;
  add(target: string, body: string, mark: string, check: Check): Promise<void>;
}

const ErrorsSchema = z.array(z.object({ type: z.string().optional().catch(undefined), message: z.string().catch(""), extensions: z.object({ code: z.string() }).optional().catch(undefined) }));

/** The reply of a GraphQL service: its data, or the Failure it stands for. */
function readReply<T>(status: number, header: (name: string) => string | null | undefined, body: string, data: z.ZodType<T>, unauthorized: TicketError): T {
  const json = ((): { data?: unknown; errors?: unknown; message?: unknown } | null => {
    try {
      return JSON.parse(body) as { data?: unknown } | null;
    } catch {
      return null; // an error page: its status says enough
    }
  })();
  const errors = ErrorsSchema.safeParse(json?.errors).data ?? [];
  const says = (pattern: RegExp) => pattern.test([json?.message ?? "", ...errors.map(({ type, message, extensions }) => `${type ?? ""} ${extensions?.code ?? ""} ${message}`)].join("\n"));
  // Errors next to a result: something was done all the same.
  const sure = !Object.values(json?.data ?? {}).some((value) => value !== null);
  const wait = Number(header("retry-after"));
  if (status === 429 || says(/RATE_?LIMIT|rate limit/i)) throw new Failure("rateLimited", sure, wait > 0 ? wait * 1000 : READ_EVERY_MS);
  if (status === 401 || says(/AUTHENTICATION_ERROR/)) throw new Failure(unauthorized, true);
  if (status >= 500) throw new Failure("failed", false, wait > 0 ? wait * 1000 : 0);
  if (says(/NOT_FOUND|not found/i) || status === 404) throw new Failure("notFound", sure);
  if (says(/FORBIDDEN|INSUFFICIENT_SCOPES|Resource not accessible/i) || status === 403) throw new Failure("denied", sure);
  if (errors.length > 0 || status >= 400) throw new Failure("failed", sure);
  const parsed = data.safeParse(json?.data);
  if (!parsed.success) throw new Failure("failed", false);
  return parsed.data;
}

const MARKER = /<!-- markspot:([0-9a-f]{32}) -->\s*$/;

const GITHUB_READ = `query($owner:String!,$repo:String!,$number:Int!,$count:Int!,$before:String){viewer{id} repository(owner:$owner,name:$repo){issue(number:$number){id closed comments(last:$count,before:$before){pageInfo{hasPreviousPage startCursor} nodes{body createdAt viewerDidAuthor author{login ... on User{id}}}}}}}`;
const GITHUB_ADD = `mutation($target:ID!,$body:String!){addComment(input:{subjectId:$target,body:$body}){subject{id}}}`;
const GitHubIssueSchema = z.object({
  viewer: z.object({ id: z.string() }),
  repository: z.object({
    issue: z.object({
      id: z.string(),
      closed: z.boolean(),
      comments: z.object({
        pageInfo: z.object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullable() }),
        nodes: z.array(z.object({ body: z.string(), createdAt: z.string(), viewerDidAuthor: z.boolean(), author: z.object({ login: z.string(), id: z.string().optional() }).nullable() })),
      }),
    }).nullable(),
  }).nullable(),
});
const GitHubAddedSchema = z.object({ addComment: z.object({ subject: z.object({ id: z.string() }).nullable() }) });

/** Through gh, which keeps its own token: Markspot never asks for it. */
function github(computer: Computer, run: RunProgram): Service {
  async function call<T>(query: string, variables: object, data: z.ZodType<T>, check: Check): Promise<T> {
    const gh = findProgram("gh", computer);
    if (!gh) throw new Failure("noTool", true);
    await check();
    // Without the logs that show the requests, and without what is made for a terminal.
    const { GH_DEBUG: _ghDebug, DEBUG: _debug, GH_FORCE_TTY: _tty, CLICOLOR_FORCE: _color, ...env } = computer.env;
    const ran = await run(gh, ["api", "graphql", "--hostname", "github.com", "--include", "--input", "-"], {
      input: JSON.stringify({ query, variables }),
      env: { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
      timeoutMs: TIMEOUT_MS,
    }).catch(() => {
      throw new Failure("noTool", true);
    });
    if (ran.timedOut) throw new Failure("offline", false);
    if (ran.code === 4) throw new Failure("noLogin", true);
    const [, status, headers = "", body = ""] = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n([^]*?)\r?\n\r?\n([^]*)$/.exec(ran.stdout) ?? [];
    // No reply at all: the network, or a gh too old for these options.
    if (!status) throw new Failure(/unknown flag|unknown command/.test(ran.stderr) ? "noTool" : "offline", false);
    const header = (name: string) => new RegExp(`^${name}:\\s*(.*?)\\s*$`, "im").exec(headers)?.[1];
    return readReply(Number(status), header, body, data, "noLogin");
  }
  return {
    async read(ticket, before, check) {
      if (ticket.service !== "github") throw new Failure("failed", true);
      const { owner, repo, number } = ticket;
      const { viewer, repository } = await call(GITHUB_READ, { owner, repo, number, count: COMMENTS_PER_PAGE, before }, GitHubIssueSchema, check);
      const issue = repository?.issue;
      if (!issue) throw new Failure("notFound", true);
      const { nodes, pageInfo } = issue.comments;
      return {
        target: issue.id,
        viewer: viewer.id,
        closed: issue.closed,
        // Someone else can copy the hidden mark: it is only sure in a comment of this account.
        comments: nodes.map(({ body, createdAt, viewerDidAuthor, author }) => ({ text: body, at: createdAt, author: author?.login ?? "ghost", account: author?.id ?? null, mark: MARKER.exec(body)?.[1] ?? null, sure: viewerDidAuthor })).reverse(),
        older: pageInfo.hasPreviousPage ? pageInfo.startCursor : null,
      };
    },
    async add(target, body, mark, check) {
      await call(GITHUB_ADD, { target, body: `${body}\n\n<!-- markspot:${mark} -->` }, GitHubAddedSchema, check);
    },
  };
}

/** The id Linear is asked to give to the comment: it refuses the same one twice. */
const commentId = (mark: string): string => mark.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

const LINEAR_READ = `query($key:String!,$count:Int!,$after:String){viewer{id} issue(id:$key){id url completedAt canceledAt state{type} comments(first:$count,after:$after){pageInfo{hasNextPage endCursor} nodes{id body createdAt user{id displayName} externalUser{displayName} botActor{name}}}}}`;
const LINEAR_ADD = `mutation($id:String!,$target:String!,$body:String!){commentCreate(input:{id:$id,issueId:$target,body:$body}){success}}`;
const LINEAR_FIND = `query($id:String!){comment(id:$id){id}}`;
const LinearIssueSchema = z.object({
  viewer: z.object({ id: z.string() }),
  issue: z.object({
    id: z.string(),
    url: z.string(),
    completedAt: z.string().nullable(),
    canceledAt: z.string().nullable(),
    state: z.object({ type: z.string() }),
    comments: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      nodes: z.array(z.object({
        id: z.string(),
        body: z.string(),
        createdAt: z.string(),
        user: z.object({ id: z.string(), displayName: z.string() }).nullable(),
        externalUser: z.object({ displayName: z.string() }).nullable(),
        botActor: z.object({ name: z.string().nullable() }).nullable(),
      })),
    }),
  }),
});

function linear(keychain: Keychain, request: typeof fetch): Service {
  async function call<T>(query: string, variables: object, data: z.ZodType<T>, check: Check): Promise<T> {
    await check(); // the system may ask the person for a password: not for nothing
    const key = await keychain.get().catch(() => null);
    if (!key) throw new Failure("noKey", true);
    await check();
    let response: Response;
    let body: string;
    try {
      response = await request("https://api.linear.app/graphql", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: key },
        body: JSON.stringify({ query, variables }),
        redirect: "error", // the key goes to no other address
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await response.text();
    } catch {
      throw new Failure("offline", false);
    }
    return readReply(response.status, (name) => response.headers.get(name), body, data, "noKey");
  }
  return {
    async read(ticket, after, check) {
      if (ticket.service !== "linear") throw new Failure("failed", true);
      const { viewer, issue } = await call(LINEAR_READ, { key: ticket.key, count: COMMENTS_PER_PAGE, after }, LinearIssueSchema, check);
      // The key opens one workspace, where another issue can have the same number.
      const found = parseTicket(issue.url);
      if (found?.service !== "linear" || found.workspace.toLowerCase() !== ticket.workspace.toLowerCase()) throw new Failure("notFound", true);
      const { nodes, pageInfo } = issue.comments;
      return {
        target: issue.id,
        viewer: viewer.id,
        closed: issue.completedAt !== null || issue.canceledAt !== null || ["completed", "canceled", "duplicate"].includes(issue.state.type),
        comments: nodes.map(({ id, body, createdAt, user, externalUser, botActor }) => ({ text: body, at: createdAt, author: user?.displayName ?? externalUser?.displayName ?? botActor?.name ?? "Linear", account: user?.id ?? null, mark: id.replaceAll("-", ""), sure: true })),
        older: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    },
    async add(target, body, mark, check) {
      const id = commentId(mark);
      try {
        const { commentCreate } = await call(LINEAR_ADD, { id, target, body }, z.object({ commentCreate: z.object({ success: z.boolean() }) }), check);
        if (!commentCreate.success) throw new Failure("failed", true);
      } catch (error) {
        // Refused: perhaps because this id is taken, by the answer itself.
        const there = error instanceof Failure && error.kind === "failed" && error.sure && (await call(LINEAR_FIND, { id }, z.object({ comment: z.object({ id: z.string() }) }), check).then(() => true, () => false));
        if (!there) throw error;
      }
    },
  };
}

// ------------------------------------------------------------- tickets

export interface TicketsOptions {
  store: Pick<ThreadReader, "get" | "list">;
  files: TicketFiles;
  /** tickets/ next to the key (ticketsDirOf). */
  ticketsDir: string;
  computer: Computer;
  run: RunProgram;
  request: typeof fetch;
  keychain: Keychain;
}

export type TicketOutcome = { ok: true; ticket: TicketView } | { ok: false; reason: string };

export interface Tickets {
  /** The ticket of a note, for its card. Adds the answer first if it is still waiting. */
  view(id: AnnotationId): Promise<TicketOutcome>;
  /** address: null unlinks. */
  link(id: AnnotationId, address: string | null): Promise<TicketOutcome>;
  setSync(id: AnnotationId, origin: string, on: boolean): Promise<TicketOutcome>;
  /** The note was just resolved, here or by another program. Never throws. */
  resolved(id: AnnotationId): Promise<void>;
  /** Adds the answers written while no browser was open, and forgets the deleted notes. Never throws. */
  catchUp(): Promise<void>;
  /** The notes folder was read again: forgets what was kept of a deleted note, and a link that is no longer there. Never throws. */
  scanned(): Promise<void>;
  /** No new request starts after this. */
  close(): void;
}

type Seen = Pick<TicketView, "state" | "comments">;

export function createTickets({ store, files, ticketsDir, computer, run, request, keychain }: TicketsOptions): Tickets {
  const now = () => Date.now();
  const services: Record<Ticket["service"], Service> = { github: github(computer, run), linear: linear(keychain, request) };
  const pausedUntil = { github: 0, linear: 0 };
  /** The last reading of each ticket, by address. In memory only. */
  const lastRead = new Map<string, { at: number; seen: Seen | Failure }>();
  /** The readings under way, by address: the cards of the same ticket wait for the same one. */
  const reading = new Map<string, Promise<unknown>>();
  /** The last try to add each answer that failed, by mark. */
  const lastTry = new Map<string, { at: number; error: TicketError | null }>();
  const queues = new Map<AnnotationId, Promise<unknown>>();
  let closed = false;

  /** One piece of work at a time for each note. */
  function inOrder<T>(id: AnnotationId, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
    queues.set(id, run);
    void run.catch(() => undefined).then(() => queues.get(id) === run && queues.delete(id));
    return run;
  }

  async function ask<T>(service: Ticket["service"], work: () => Promise<T>): Promise<T> {
    if (closed) throw new Failure("failed", true);
    if (now() < pausedUntil[service]) throw new Failure("rateLimited", true);
    try {
      return await work();
    } catch (error) {
      if (error instanceof Stopped) throw error;
      const failure = error instanceof Failure ? error : new Failure("failed", false);
      if (failure.waitMs > 0) pausedUntil[service] = now() + failure.waitMs;
      throw failure;
    }
  }

  /** Is this an answer that Markspot added, of this note or of another one? */
  const isOurs = ({ mark, sure }: Page["comments"][number]) => sure && mark !== null && files.isMark(mark);

  /**
   * Reads the ticket, back to the last comments of people, or to `answer` if it is searched there, for a comment
   * written since that time. What the card shows is kept in lastRead.
   */
  async function readTicket(ticket: Ticket, check: Check, search?: { since: string; isAnswer(comment: Page["comments"][number]): boolean }): Promise<Page & { found: boolean }> {
    const service = services[ticket.service];
    const from = search ? Date.parse(search.since) - CLOCK_MARGIN_MS : 0;
    const shown: TicketComment[] = [];
    try {
      const page = await ask(ticket.service, () => service.read(ticket, null, check));
      let { comments, older } = page;
      for (let pages = 1; ; pages++) {
        shown.push(...comments.filter((comment) => !isOurs(comment)).slice(0, SHOWN_COMMENTS - shown.length));
        const found = search !== undefined && comments.some(search.isAnswer);
        const isWhole = older === null || shown.length === SHOWN_COMMENTS || pages === MAX_PAGES;
        if (isWhole) {
          lastRead.set(ticket.url, {
            at: now(),
            seen: {
              state: page.closed ? "closed" : "open",
              comments: shown.map(({ author, at, text }) => ({ author: cutText(author, 100), at, text: text.length > SHOWN_CHARS ? `${cutText(text, SHOWN_CHARS)}…` : text })).reverse(),
            },
          });
        }
        if (search ? found || older === null || comments.some(({ at }) => Date.parse(at) < from) : isWhole) return { ...page, found };
        // The answer may be further back: adding it could write it twice.
        if (pages === MAX_PAGES) throw new Failure("tooMany", true);
        const cursor = older;
        ({ comments, older } = await ask(ticket.service, () => service.read(ticket, cursor, check)));
      }
    } catch (error) {
      if (error instanceof Stopped) throw error;
      // Reading changes nothing on the ticket, whatever went wrong.
      const failure = new Failure(error instanceof Failure ? error.kind : "failed", true);
      if (failure.kind !== "tooMany") lastRead.set(ticket.url, { at: now(), seen: failure });
      throw failure;
    }
  }

  const recentOf = (url: string) => {
    const last = lastRead.get(url);
    return last && now() - last.at < READ_EVERY_MS ? last.seen : undefined;
  };

  /** For the cards only. One reading at a time for each ticket, whatever the number of its notes. */
  async function look(ticket: Ticket, check: Check): Promise<void> {
    for (let under; (under = reading.get(ticket.url)); ) await under;
    // The one before may have been stopped by the choice of its own note.
    if (recentOf(ticket.url)) return;
    const run = readTicket(ticket, check).then(() => undefined, () => undefined);
    reading.set(ticket.url, run);
    await run.finally(() => reading.delete(ticket.url));
  }

  type Answer = NonNullable<Awaited<ReturnType<TicketFiles["answer"]>>>;
  async function sentOf(id: AnnotationId, link: TicketLink, since: string | undefined, answer: Answer | null): Promise<TicketView["sent"]> {
    if (!answer) return "none";
    if (await files.isSent(id, answer.mark)) return "added";
    if (!since) return "none";
    if (!answer.signed) return "unsigned";
    const at = Date.parse(answer.resolution.resolvedAt);
    // Written for this ticket, by a computer that followed it then: a link put back in the notes folder does not make it go.
    const isFor = answer.ticket?.url === link.url && answer.ticket.origin === link.origin;
    return isFor && !answer.isBack && at >= Date.parse(link.at) && at >= Date.parse(since) ? "waiting" : "before";
  }

  const state = async (id: AnnotationId, thread: Thread) => {
    const link = await files.link(id);
    // The site of a linked note is the signed one: an address changed in the notes folder does not turn it on.
    const site = link ? link.origin : siteOf(thread.annotation.page.url);
    const since = site === null ? undefined : await siteSince(ticketsDir, site);
    const answer = link && (await files.answer(id, link.url));
    return { link, since, answer, sent: link?.here ? await sentOf(id, link, since, answer) : ("none" as const) };
  };

  /** Still linked to this ticket, on a site still turned on; with an answer, still waiting to be added. */
  const checkOf = (id: AnnotationId, thread: Thread, ticket: Ticket, answer?: Answer): Check => async () => {
    const fresh = await state(id, thread);
    const follows = !closed && fresh.link?.here === true && fresh.link.url === ticket.url && fresh.since !== undefined;
    if (!follows || (answer && (fresh.sent !== "waiting" || fresh.answer?.mark !== answer.mark))) throw new Stopped();
  };

  /** Adds the answer to the ticket, once. Returns what the card says of it. */
  async function send(id: AnnotationId, thread: Thread, ticket: Ticket, answer: Answer): Promise<{ sent: TicketView["sent"]; error: TicketError | null }> {
    const claim = await files.claim(id, answer.mark, now());
    if (claim === "sent") return { sent: "added", error: null };
    if (claim === "busy") return { sent: "waiting", error: null };
    const began = now();
    const { mark, resolution } = answer;
    const check = checkOf(id, thread, ticket, answer);
    let isAsked = false;
    let isCopied = false;
    try {
      const { target, viewer, found } = await readTicket(ticket, check, {
        since: resolution.resolvedAt,
        isAnswer(comment) {
          if (comment.mark !== mark) return false;
          // The account of an earlier try, which this computer signed, may not be the one of today.
          if (comment.sure || (comment.account !== null && claim.triedAs(comment.account))) return true;
          isCopied = true;
          return false;
        },
      });
      if (!found) {
        // That other account may have added it where this one does not see it.
        if (claim.triedAsOther(viewer)) throw new Failure("otherAccount", true);
        // gh may have changed account between the reading and the adding of an earlier try, whose end is unknown: the
        // mark under another name is then the answer. Or a copy of it: so it is neither added again nor said to be there.
        if (isCopied && claim.triedAs(viewer)) throw new Failure("otherAccount", true);
        await claim.startAs(viewer);
        const checkAdd: Check = async () => {
          await check();
          // This computer slept in between: another one may have taken over.
          if (now() - began > STALE_CLAIM_MS / 2 || !(await claim.holds())) throw new Failure("offline", true);
          isAsked = true;
        };
        await ask(ticket.service, () => services[ticket.service].add(target, ticketComment(resolution.author, resolution.reply), mark, checkAdd));
      }
    } catch (error) {
      const isSure = !isAsked || (error instanceof Failure && error.sure);
      if (isSure) await claim.release().catch(() => undefined);
      return { sent: "waiting", error: error instanceof Stopped ? null : error instanceof Failure ? error.kind : "failed" };
    }
    // Not written: the next try, once this one is stale, finds the comment on the ticket.
    await claim.sent().catch(() => undefined);
    return { sent: "added", error: null };
  }

  /** onlySend: nobody looks at the card, so the ticket is read only to add an answer. */
  async function work(id: AnnotationId, onlySend = false): Promise<TicketOutcome> {
    const thread = await store.get(id);
    if (!thread) return { ok: false, reason: "note not found" };
    const { link, since, answer, sent } = await state(id, thread);
    const ticket = link && parseTicket(link.url);
    const view: TicketView = { link: ticket && { service: ticket.service, url: ticket.url, label: ticket.label, here: link.here }, sync: since !== undefined, state: "unknown", sent, comments: [], error: null };
    if (!ticket || !link.here || !since || (onlySend && sent !== "waiting")) return { ok: true, ticket: view };
    if (sent === "waiting" && answer) {
      const last = lastTry.get(answer.mark);
      if (last && now() - last.at < READ_EVERY_MS) view.error = last.error;
      // The card opened again and again without network does not try each time. A new answer always does.
      else if (onlySend || !(recentOf(ticket.url) instanceof Failure)) {
        Object.assign(view, await send(id, thread, ticket, answer));
        if (view.sent === "waiting") lastTry.set(answer.mark, { at: now(), error: view.error });
        else lastTry.delete(answer.mark);
      }
    }
    if (onlySend) return { ok: true, ticket: view };
    if (!recentOf(ticket.url)) await look(ticket, checkOf(id, thread, ticket));
    // Turned off or unlinked meanwhile: nothing more of the ticket shows.
    const fresh = await state(id, thread);
    if (!fresh.link?.here || fresh.link.url !== ticket.url || !fresh.since) return work(id);
    const seen = recentOf(ticket.url);
    if (seen instanceof Failure) view.error ??= seen.kind;
    else if (seen) Object.assign(view, seen);
    return { ok: true, ticket: view };
  }

  return {
    view: (id) => inOrder(id, () => work(id)),

    link: (id, address) =>
      inOrder(id, async () => {
        const ticket = address === null ? null : parseTicket(address);
        if (address !== null && !ticket) return { ok: false, reason: "not a ticket" };
        const thread = await store.get(id);
        if (!thread) return { ok: false, reason: "note not found" };
        if (thread.annotation.undoes) return { ok: false, reason: "request to undo" };
        const link = ticket && { url: ticket.url, origin: siteOf(thread.annotation.page.url) ?? "null", at: new Date(now()).toISOString() as IsoTime };
        const outcome = await files.setLink(id, link);
        if (outcome !== "written") return { ok: false, reason: outcome === "nokey" ? "no dispatch key" : "note not found" };
        if (ticket) lastRead.delete(ticket.url);
        lastTry.clear();
        return work(id);
      }),

    async setSync(id, origin, on) {
      const thread = await store.get(id);
      if (!thread) return { ok: false, reason: "note not found" };
      const site = siteOf(origin);
      if (site === null || site !== origin || site !== siteOf(thread.annotation.page.url)) return { ok: false, reason: "not the site of the note" };
      await setSite(ticketsDir, site, on ? new Date(now()).toISOString() : null);
      for (const [url, { seen }] of lastRead) if (seen instanceof Failure) lastRead.delete(url);
      lastTry.clear();
      return this.view(id);
    },

    resolved: (id) => inOrder(id, () => work(id, true)).then(() => undefined, () => undefined),

    async catchUp() {
      try {
        await files.prune(now());
        if (!(await anySite(ticketsDir))) return;
        /** A service that does not answer for one note does not for the others. */
        const down = new Set<string>();
        for (const { annotation } of await store.list({ state: "resolved" })) {
          if (closed) return;
          const site = siteOf(annotation.page.url);
          const link = site !== null && (await siteSince(ticketsDir, site)) ? await files.link(annotation.id) : null;
          const service = link?.here && parseTicket(link.url)?.service;
          if (!service || down.has(service)) continue;
          const outcome = await inOrder(annotation.id, () => work(annotation.id, true));
          if (outcome.ok && ["offline", "noTool", "noLogin", "noKey", "rateLimited"].includes(outcome.ticket.error ?? "")) down.add(service);
        }
      } catch {
        // the notes folder does not answer: the cards will try
      }
    },

    scanned: () => files.prune(now()).catch(() => undefined),

    close: () => void (closed = true),
  };
}
