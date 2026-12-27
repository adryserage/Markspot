// The tickets linked to the notes: the only file of the local program that talks to GitHub or Linear.
//
// Nothing starts, neither gh, nor the keychain, nor a request, for a note whose site is not turned on. An answer
// goes once: the try is first reserved in the note's folder (TicketFiles.claim), then the ticket is searched for
// that answer, then it is added. A failure that may have added it keeps the reservation: the next try, once it is
// stale, searches again. Nothing read on a ticket is written to the disk, and nothing a program or a service says
// about a failure leaves this file: only one of TICKET_ERRORS does.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import * as z from "zod/v4";
import type { AnnotationId, IsoTime, Thread } from "../core/model.ts";
import { TicketSettingsSchema } from "../core/schema.ts";
import { parseTicket, ticketComment, type Ticket, type TicketComment, type TicketError, type TicketView } from "../core/ticket.ts";
import { STALE_CLAIM_MS, renameRetry, type ThreadReader, type TicketFiles, type TicketLink } from "../store/store.ts";
import type { Keychain } from "./keychain.ts";
import { findProgram, type Computer, type RunProgram } from "./program.ts";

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

// ------------------------------------------------------------ settings

type Settings = z.infer<typeof TicketSettingsSchema>;

/** Absent, unreadable or of another shape: every site is off. */
export async function readTicketSettings(file: string): Promise<Settings> {
  const none: Settings = { schemaVersion: 1, sites: {} };
  try {
    return TicketSettingsSchema.safeParse(JSON.parse(await readFile(file, "utf8"))).data ?? none;
  } catch {
    return none;
  }
}

export async function changeTicketSettings(file: string, change: (settings: Settings) => Settings): Promise<void> {
  const next = change(await readTicketSettings(file));
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await renameRetry(tmp, file);
}

const sinceOf = (settings: Settings, origin: string | null): string | undefined =>
  origin !== null && Object.hasOwn(settings.sites, origin) ? settings.sites[origin] : undefined;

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

interface Page {
  /** What a new comment is attached to. */
  target: string;
  closed: boolean;
  /** Newest first. mine: written with the account of this computer. */
  comments: (TicketComment & { id: string; body: string; mine: boolean })[];
  /** To read the page before; null: this is the first one. */
  older: string | null;
}

interface Service {
  read(ticket: Ticket, before: string | null): Promise<Page>;
  add(target: string, body: string, mark: string): Promise<void>;
  /** Is this comment the answer named by mark? */
  isAnswer(comment: Page["comments"][number], mark: string): boolean;
  /** Is it an answer that Markspot added, of this note (marks) or of another one? */
  isOurs(comment: Page["comments"][number], marks: string[]): boolean;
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

const GITHUB_READ = `query($owner:String!,$repo:String!,$number:Int!,$count:Int!,$before:String){repository(owner:$owner,name:$repo){issue(number:$number){id closed comments(last:$count,before:$before){pageInfo{hasPreviousPage startCursor} nodes{id body createdAt viewerDidAuthor author{login}}}}}}`;
const GITHUB_ADD = `mutation($target:ID!,$body:String!){addComment(input:{subjectId:$target,body:$body}){subject{id}}}`;
const GitHubIssueSchema = z.object({
  repository: z.object({
    issue: z.object({
      id: z.string(),
      closed: z.boolean(),
      comments: z.object({
        pageInfo: z.object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullable() }),
        nodes: z.array(z.object({ id: z.string(), body: z.string(), createdAt: z.string(), viewerDidAuthor: z.boolean(), author: z.object({ login: z.string() }).nullable() })),
      }),
    }).nullable(),
  }).nullable(),
});
const GitHubAddedSchema = z.object({ addComment: z.object({ subject: z.object({ id: z.string() }).nullable() }) });

/** Through gh, which keeps its own token: Markspot never asks for it. */
function github(computer: Computer, run: RunProgram): Service {
  async function call<T>(query: string, variables: object, data: z.ZodType<T>): Promise<T> {
    const gh = findProgram("gh", computer);
    if (!gh) throw new Failure("noTool", true);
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
    async read(ticket, before) {
      if (ticket.service !== "github") throw new Failure("failed", true);
      const { owner, repo, number } = ticket;
      const issue = (await call(GITHUB_READ, { owner, repo, number, count: COMMENTS_PER_PAGE, before }, GitHubIssueSchema)).repository?.issue;
      if (!issue) throw new Failure("notFound", true);
      const { nodes, pageInfo } = issue.comments;
      return {
        target: issue.id,
        closed: issue.closed,
        comments: nodes.map(({ id, body, createdAt, viewerDidAuthor, author }) => ({ id, body, text: body, at: createdAt, mine: viewerDidAuthor, author: author?.login ?? "ghost" })).reverse(),
        older: pageInfo.hasPreviousPage ? pageInfo.startCursor : null,
      };
    },
    async add(target, body, mark) {
      await call(GITHUB_ADD, { target, body: `${body}\n\n<!-- markspot:${mark} -->` }, GitHubAddedSchema);
    },
    // Someone else can copy the hidden mark: only a comment of this account counts.
    isAnswer: ({ mine, body }, mark) => mine && MARKER.exec(body)?.[1] === mark,
    isOurs: ({ mine, body }) => mine && MARKER.test(body),
  };
}

/** The id Linear is asked to give to the comment: it refuses the same one twice. */
function commentId(mark: string): string {
  const variant = ((Number.parseInt(mark[16]!, 16) & 3) | 8).toString(16);
  return `${mark.slice(0, 8)}-${mark.slice(8, 12)}-4${mark.slice(13, 16)}-${variant}${mark.slice(17, 20)}-${mark.slice(20, 32)}`;
}

const LINEAR_READ = `query($key:String!,$count:Int!,$after:String){issue(id:$key){id url completedAt canceledAt state{type} comments(first:$count,after:$after){pageInfo{hasNextPage endCursor} nodes{id body createdAt user{displayName isMe} externalUser{displayName} botActor{name}}}}}`;
const LINEAR_ADD = `mutation($id:String!,$target:String!,$body:String!){commentCreate(input:{id:$id,issueId:$target,body:$body}){success}}`;
const LINEAR_FIND = `query($id:String!){comment(id:$id){id}}`;
const LinearIssueSchema = z.object({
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
        user: z.object({ displayName: z.string(), isMe: z.boolean() }).nullable(),
        externalUser: z.object({ displayName: z.string() }).nullable(),
        botActor: z.object({ name: z.string().nullable() }).nullable(),
      })),
    }),
  }),
});

function linear(keychain: Keychain, request: typeof fetch): Service {
  async function call<T>(query: string, variables: object, data: z.ZodType<T>): Promise<T> {
    const key = await keychain.get().catch(() => null);
    if (!key) throw new Failure("noKey", true);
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
    async read(ticket, after) {
      if (ticket.service !== "linear") throw new Failure("failed", true);
      const { issue } = await call(LINEAR_READ, { key: ticket.key, count: COMMENTS_PER_PAGE, after }, LinearIssueSchema);
      // The key opens one workspace, where another issue can have the same number.
      const found = parseTicket(issue.url);
      if (found?.service !== "linear" || found.workspace.toLowerCase() !== ticket.workspace.toLowerCase()) throw new Failure("notFound", true);
      const { nodes, pageInfo } = issue.comments;
      return {
        target: issue.id,
        closed: issue.completedAt !== null || issue.canceledAt !== null || ["completed", "canceled", "duplicate"].includes(issue.state.type),
        comments: nodes.map(({ id, body, createdAt, user, externalUser, botActor }) => ({ id, body, text: body, at: createdAt, mine: user?.isMe === true, author: user?.displayName ?? externalUser?.displayName ?? botActor?.name ?? "Linear" })),
        older: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    },
    async add(target, body, mark) {
      const id = commentId(mark);
      try {
        const { commentCreate } = await call(LINEAR_ADD, { id, target, body }, z.object({ commentCreate: z.object({ success: z.boolean() }) }));
        if (!commentCreate.success) throw new Failure("failed", true);
      } catch (error) {
        // Refused: perhaps because this id is taken, by the answer itself.
        const there = error instanceof Failure && error.kind === "failed" && error.sure && (await call(LINEAR_FIND, { id }, z.object({ comment: z.object({ id: z.string() }) })).then(() => true, () => false));
        if (!there) throw error;
      }
    },
    isAnswer: ({ id }, mark) => id === commentId(mark),
    isOurs: ({ id, mine, body }, marks) => marks.some((mark) => id === commentId(mark)) || (mine && /^(`{3,})text\n[^]*\n\1$/.test(body.trim())),
  };
}

// ------------------------------------------------------------- tickets

export interface TicketsOptions {
  store: Pick<ThreadReader, "get" | "list">;
  files: TicketFiles;
  /** ticket-sites.json (ticketSitesOf). */
  settingsFile: string;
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
  /** Adds the answers written while no browser was open. Never throws. */
  catchUp(): Promise<void>;
  /** No new request starts after this. */
  close(): void;
}

type Seen = Pick<TicketView, "state" | "comments">;

export function createTickets({ store, files, settingsFile, computer, run, request, keychain }: TicketsOptions): Tickets {
  const now = () => Date.now();
  const services: Record<Ticket["service"], Service> = { github: github(computer, run), linear: linear(keychain, request) };
  const pausedUntil = { github: 0, linear: 0 };
  /** The last reading of each ticket, by address. In memory only. */
  const lastRead = new Map<string, { at: number; seen: Seen | Failure }>();
  /** The last try to add each answer that failed, by mark. */
  const lastTry = new Map<string, { at: number; error: TicketError | null }>();
  const queues = new Map<AnnotationId, Promise<unknown>>();
  let settingsQueue: Promise<unknown> = Promise.resolve();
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
      const failure = error instanceof Failure ? error : new Failure("failed", false);
      if (failure.waitMs > 0) pausedUntil[service] = now() + failure.waitMs;
      throw failure;
    }
  }

  /** Reads the ticket, back to the comments of `search.since` if an answer is searched there. */
  async function readTicket(id: AnnotationId, ticket: Ticket, search?: { mark: string; since: string }): Promise<{ target: string; found: boolean }> {
    const service = services[ticket.service];
    try {
      const page = await ask(ticket.service, () => service.read(ticket, null));
      const marks = await files.marks(id);
      const shown = page.comments.filter((comment) => !service.isOurs(comment, marks)).slice(0, SHOWN_COMMENTS).reverse();
      lastRead.set(ticket.url, {
        at: now(),
        seen: {
          state: page.closed ? "closed" : "open",
          comments: shown.map(({ author, at, text }) => ({ author: author.slice(0, 100), at, text: text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text })),
        },
      });
      const { target } = page;
      if (!search) return { target, found: false };
      const from = Date.parse(search.since) - CLOCK_MARGIN_MS;
      let { comments, older } = page;
      for (let pages = 1; ; pages++) {
        if (comments.some((comment) => service.isAnswer(comment, search.mark))) return { target, found: true };
        if (older === null || comments.some(({ at }) => Date.parse(at) < from)) return { target, found: false };
        // The answer may be further back: adding it could write it twice.
        if (pages === MAX_PAGES) throw new Failure("tooMany", true);
        const cursor = older;
        ({ comments, older } = await ask(ticket.service, () => service.read(ticket, cursor)));
      }
    } catch (error) {
      // Reading changes nothing on the ticket, whatever went wrong.
      const failure = new Failure(error instanceof Failure ? error.kind : "failed", true);
      if (failure.kind !== "tooMany") lastRead.set(ticket.url, { at: now(), seen: failure });
      throw failure;
    }
  }

  type Answer = NonNullable<Awaited<ReturnType<TicketFiles["answer"]>>>;
  async function sentOf(id: AnnotationId, link: TicketLink, since: string | undefined, answer: Answer | null): Promise<TicketView["sent"]> {
    if (!answer) return "none";
    if (await files.isSent(id, answer.mark)) return "added";
    if (!since) return "none";
    if (!answer.signed) return "unsigned";
    const at = Date.parse(answer.resolution.resolvedAt);
    return at >= Date.parse(link.at) && at >= Date.parse(since) ? "waiting" : "before";
  }

  const state = async (id: AnnotationId, thread: Thread) => {
    const link = await files.link(id);
    // The site of a linked note is the signed one: an address changed in the notes folder does not turn it on.
    const since = sinceOf(await readTicketSettings(settingsFile), link ? link.origin : siteOf(thread.annotation.page.url));
    const answer = link && (await files.answer(id, link.url));
    return { link, since, answer, sent: link ? await sentOf(id, link, since, answer) : ("none" as const) };
  };

  /** Adds the answer to the ticket, once. Returns what the card says of it. */
  async function send(id: AnnotationId, thread: Thread, ticket: Ticket, answer: Answer): Promise<{ sent: TicketView["sent"]; error: TicketError | null }> {
    const claim = await files.claim(id, answer.mark, now());
    if (claim === "sent") return { sent: "added", error: null };
    if (claim === "busy") return { sent: "waiting", error: null };
    const began = now();
    try {
      const { target, found } = await readTicket(id, ticket, { mark: answer.mark, since: answer.resolution.resolvedAt });
      if (!found) {
        // Reopened, unlinked or turned off while the ticket was read.
        const fresh = await state(id, thread);
        if (fresh.sent !== "waiting" || fresh.answer?.mark !== answer.mark) throw new Failure("failed", true);
        // This computer slept in between: another one may have taken over.
        if (now() - began > STALE_CLAIM_MS / 2) throw new Failure("offline", true);
        const { author, reply } = answer.resolution;
        await ask(ticket.service, () => services[ticket.service].add(target, ticketComment(author, reply), answer.mark));
      }
    } catch (error) {
      const failure = error instanceof Failure ? error : new Failure("failed", false);
      if (failure.sure) await claim.release().catch(() => undefined);
      return { sent: "waiting", error: failure.kind };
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
    const view: TicketView = { link: ticket && { service: ticket.service, url: ticket.url, label: ticket.label }, sync: since !== undefined, state: "unknown", sent, comments: [], error: null };
    if (!ticket || !since || (onlySend && sent !== "waiting")) return { ok: true, ticket: view };
    const isRecent = (last: { at: number } | undefined) => last !== undefined && now() - last.at < READ_EVERY_MS;
    const recent = () => (isRecent(lastRead.get(ticket.url)) ? lastRead.get(ticket.url)!.seen : undefined);
    if (sent === "waiting" && answer) {
      const last = lastTry.get(answer.mark);
      if (isRecent(last)) view.error = last!.error;
      // The card opened again and again without network does not try each time. A new answer always does.
      else if (onlySend || !(recent() instanceof Failure)) {
        Object.assign(view, await send(id, thread, ticket, answer));
        if (view.sent === "waiting") lastTry.set(answer.mark, { at: now(), error: view.error });
        else lastTry.delete(answer.mark);
      }
    }
    if (onlySend) return { ok: true, ticket: view };
    if (!recent()) await readTicket(id, ticket).catch(() => undefined);
    const seen = recent();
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
      const change = settingsQueue.then(() =>
        changeTicketSettings(settingsFile, (settings) => {
          const { [site]: since, ...others } = settings.sites;
          return { ...settings, sites: on ? { ...others, [site]: since ?? new Date(now()).toISOString() } : others };
        }),
      );
      settingsQueue = change.catch(() => undefined);
      await change;
      for (const [url, { seen }] of lastRead) if (seen instanceof Failure) lastRead.delete(url);
      lastTry.clear();
      return this.view(id);
    },

    resolved: (id) => inOrder(id, () => work(id, true)).then(() => undefined, () => undefined),

    async catchUp() {
      try {
        const { sites } = await readTicketSettings(settingsFile);
        if (Object.keys(sites).length === 0) return;
        /** A service that does not answer for one note does not for the others. */
        const down = new Set<string>();
        for (const { annotation } of await store.list({ state: "resolved" })) {
          if (closed) return;
          const link = Object.hasOwn(sites, siteOf(annotation.page.url) ?? "") ? await files.link(annotation.id) : null;
          const service = link && parseTicket(link.url)?.service;
          if (!service || down.has(service)) continue;
          const outcome = await inOrder(annotation.id, () => work(annotation.id, true));
          if (outcome.ok && ["offline", "noTool", "noLogin", "noKey", "rateLimited"].includes(outcome.ticket.error ?? "")) down.add(service);
        }
      } catch {
        // the notes folder does not answer: the cards will try
      }
    },

    close: () => void (closed = true),
  };
}
