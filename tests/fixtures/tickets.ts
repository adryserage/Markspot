// Fakes of GitHub (behind gh) and of Linear (behind fetch), with a state: the tickets keep what is added to them.

import type { Keychain } from "../../src/host/keychain.ts";
import type { Ran, RunProgram } from "../../src/host/program.ts";

export interface FakeComment { id: string; body: string; at: string; author: string; /** Added by the local program. */ added: boolean }
interface Issue { closed: boolean; comments: FakeComment[] }

/** What goes wrong at the next calls. lost: the request is done, and its reply never arrives. */
export type Trouble = "offline" | "denied" | "unauthorized" | "notFound" | "limited" | "broken" | "noLogin" | "lost" | "refused" | null;

export class FakeService {
  issue: Issue = { closed: false, comments: [] };
  /** The account of gh, or of the Linear key. */
  account = "ada";
  /** Each request that got to the program or to the network. */
  calls: { kind: "read" | "add" | "find"; body: string; extra: unknown }[] = [];
  trouble: Trouble = null;
  /** Only for the requests that add a comment. */
  addTrouble: Trouble = null;
  /** Put in everything that comes back with an error. */
  leak = "";
  pageSize = 100;
  workspace = "ada";
  /** Waited before each answer. */
  delay: () => Promise<void> = async () => undefined;

  get added() {
    return this.issue.comments.filter(({ added }) => added);
  }

  write(author: string, body: string, at = Date.now(), added = false): FakeComment {
    const comment = { id: `c${this.issue.comments.length}`, body, at: new Date(at).toISOString(), author, added };
    this.issue.comments.push(comment);
    return comment;
  }

  #take(query: string, body: string, extra: unknown): { kind: "read" | "add" | "find"; trouble: Trouble } {
    const kind = query.startsWith("mutation") ? "add" : query.includes("comment(id:") ? "find" : "read";
    this.calls.push({ kind, body, extra });
    return { kind, trouble: this.trouble ?? (kind === "add" ? this.addTrouble : null) };
  }

  /** gh, as src/host/tickets.ts runs it. */
  gh: RunProgram = async (file, args, { input, env }) => {
    const { query, variables } = JSON.parse(input) as { query: string; variables: { before?: string | null; body?: string } };
    const { kind, trouble } = this.#take(query, input, { file, args, env });
    await this.delay();
    const say = (status: number, json: unknown, headers = ""): Ran => ({ code: status === 200 && !(json as { errors?: unknown }).errors ? 0 : 1, stdout: `HTTP/2.0 ${status} X\nContent-Type: application/json\r\n${headers}\r\n${JSON.stringify(json)}`, stderr: `gh: ${this.leak}`, timedOut: false });
    const error = (type: string) => say(200, { data: null, errors: [{ type, message: this.leak }] });
    if (trouble === "offline") return { code: 1, stdout: "", stderr: `error connecting to api.github.com ${this.leak}`, timedOut: false };
    if (trouble === "noLogin") return { code: 4, stdout: "", stderr: `run: gh auth login ${this.leak}`, timedOut: false };
    if (trouble === "unauthorized") return say(401, { message: `Bad credentials ${this.leak}` });
    if (trouble === "denied") return error("FORBIDDEN");
    if (trouble === "refused") return error("UNPROCESSABLE");
    if (trouble === "notFound") return error("NOT_FOUND");
    if (trouble === "limited") return say(403, { message: `You have exceeded a secondary rate limit ${this.leak}` }, "Retry-After: 300\r\n");
    if (trouble === "broken") return { ...say(502, null), stdout: `HTTP/2.0 502 Bad Gateway\nContent-Type: text/html\r\n\r\n<html>${this.leak}` };
    if (kind === "add") {
      this.write(this.account, variables.body!, Date.now(), true);
      if (trouble === "lost") return { code: null, stdout: "", stderr: this.leak, timedOut: true };
      return say(200, { data: { addComment: { subject: { id: "I_1" } } } });
    }
    const all = this.issue.comments;
    const end = variables.before ? Number(variables.before) : all.length;
    const start = Math.max(0, end - this.pageSize);
    const nodes = all.slice(start, end).map(({ id, body, at, author }) => ({ id, body, createdAt: at, viewerDidAuthor: author === this.account, author: { login: author, id: `U_${author}` } }));
    return say(200, { data: { viewer: { id: `U_${this.account}` }, repository: { issue: { id: "I_1", closed: this.issue.closed, comments: { pageInfo: { hasPreviousPage: start > 0, startCursor: String(start) }, nodes } } } } });
  };

  /** Linear's address, as src/host/tickets.ts asks it. */
  fetch: typeof fetch = async (url, init) => {
    const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: { after?: string | null; id?: string; key?: string; body?: string } };
    const { kind, trouble } = this.#take(query, String(init!.body), { url, init });
    await this.delay();
    const say = (status: number, json: unknown, headers = {}) => new Response(JSON.stringify(json), { status, headers });
    const error = (status: number, message: string, code: string) => say(status, { data: null, errors: [{ message: `${message} ${this.leak}`, extensions: { code } }] });
    if (trouble === "offline") throw new TypeError(`fetch failed ${this.leak}`);
    if (trouble === "unauthorized" || trouble === "noLogin") return error(401, "Authentication required", "AUTHENTICATION_ERROR");
    if (trouble === "denied") return error(403, "", "FORBIDDEN");
    if (trouble === "refused") return error(400, "", "INVALID_INPUT");
    if (trouble === "notFound") return error(400, "Entity not found: Issue", "INPUT_ERROR");
    if (trouble === "limited") return say(429, { errors: [{ message: this.leak, extensions: { code: "RATELIMITED" } }] }, { "retry-after": "300" });
    if (trouble === "broken") return new Response(this.leak, { status: 502 });
    const all = this.issue.comments;
    if (kind === "find") return all.some(({ id }) => id === variables.id) ? say(200, { data: { comment: { id: variables.id } } }) : error(400, "Entity not found: Comment", "INPUT_ERROR");
    if (kind === "add") {
      if (all.some(({ id }) => id === variables.id)) return error(400, "id already used", "INVALID_INPUT");
      this.write(this.account, variables.body!, Date.now(), true).id = variables.id!;
      if (trouble === "lost") throw new DOMException(`timeout ${this.leak}`, "TimeoutError");
      return say(200, { data: { commentCreate: { success: true } } });
    }
    const newest = [...all].reverse();
    const start = Number(variables.after ?? 0);
    const nodes = newest.slice(start, start + this.pageSize).map(({ id, body, at, author }) => ({ id, body, createdAt: at, user: { displayName: author, id: `u-${author}` }, externalUser: null, botActor: null }));
    const ended = this.issue.closed ? new Date().toISOString() : null;
    return say(200, { data: { viewer: { id: `u-${this.account}` }, issue: { id: "i1", url: `https://linear.app/${this.workspace}/issue/WEB-7/titre`, completedAt: ended, canceledAt: null, state: { type: ended ? "completed" : "started" }, comments: { pageInfo: { hasNextPage: start + this.pageSize < all.length, endCursor: String(start + this.pageSize) }, nodes } } } });
  };
}

export const LINEAR_KEY = "lin_api_FakeKeyForTheTests0123456789";

export function fakeKeychain(key: string | null = LINEAR_KEY): Keychain & { reads: number; key: string | null } {
  return {
    key,
    reads: 0,
    async get() {
      this.reads++;
      return this.key;
    },
    async set(next) {
      this.key = next;
    },
    async remove() {
      this.key = null;
    },
  };
}
