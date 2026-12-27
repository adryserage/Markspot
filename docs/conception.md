# Markspot phase 1: chosen design

Français : [conception.fr.md](conception.fr.md) · [Back to the README](../README.md)

This document keeps the phase 1 design and the reasons for it. The code has moved on since: for the current types, protocol and storage, read `src/core/model.ts`, `src/core/protocol.ts` and `src/store/store.ts`.

## What has changed since phase 1 (as of 0.6.1)

| Topic | Phase 1 design | Today |
|---|---|---|
| Transitions | open to resolved | the person can also resolve, reopen, edit and delete a note from the page |
| MCP tools | 4 | 5 (`markspot_wait_for_annotations` added), and 3 more for Claude Desktop and Claude Code when the option is checked (`src/mcp/desktop.ts`) |
| Thread | one reply per note | the person can answer Claude and the note goes for another round: one signed file per message, `turns/<n>.json`. `annotation.json` and `resolution.json` keep their shape and `schemaVersion: 1`, so an older version still reads the note, without the thread. A dispatch carries a hash of each thread with its own signature (`threads`, `threadsSig`), which older versions ignore |
| Sending to a session | none, the person asks Claude | "Send to Claude": signed dispatches (`src/store/dispatch.ts`), received by `markspot listen` or by a Claude Code channel (`src/mcp/channel.ts`) |
| Trust | `source.trust` | each note and each option is signed with a key kept outside the notes folder (`src/store/integrity.ts`); an unsigned note has an unknown author |
| Transport | native messaging only | also `markspot link`: the same protocol over HTTP on `127.0.0.1`, for another computer (`src/host/link-server.ts`) |
| Tickets | none | a note can be linked to a GitHub or Linear issue: `src/host/tickets.ts` is the only code that talks to them, off for each site until the person turns it on. Its answers are replies to requests, never pushes: an older extension takes an unknown push for a removed note |
| Typing the comment | field in the closed shadow root | iframe of the extension, which the page cannot read (`compose-frame`) |
| Screenshots | no masking | solid rectangles over what looks sensitive (`extension/src/overlay/masks.ts`, `capture.ts`) |
| Errors of the page | nothing | console errors and failed requests, kept by a script in the MAIN world from the first Alt+C (`extension/src/page-hook.ts`), cleaned and masked by `src/core/page-events.ts`, with no new permission. The last 5 failed responses are held unread (`extension/src/held-bodies.ts`) and read only when the person asks for their excerpts |
| Steps to reproduce | nothing | clicks, fields, choices, keys and pages, recorded on request by `extension/src/overlay/recorder.ts`, followed across the site by `extension/src/recording.ts`; `src/core/steps.ts` cleans them and writes the Playwright test, with no new permission and no dependency on Playwright |
| Permissions | `tabs` | `activeTab` instead, plus `unlimitedStorage` and `contextMenus` |
| Without the local program | nothing | "Copy for Claude" and the export |
| Launchers | notes folder | next to the key, outside the notes folder |

Base: candidate 2 (fable). Parts borrowed from candidates 1 (opus), 3 (sonnet) and 4 (haiku). The cross judge (fable) chose the same base.

## Synthesis decision

- Base: candidate 2. It does phase 1 with a single transition (open to resolved) and the smallest set of types, and it is the only one where a page script can neither read nor forge an annotation (closed shadow root, `isTrusted`). Starting from candidate 1 would have meant removing reopening, archiving, purging and the event log.
- Borrowed from candidate 4: on resolution, the first writer wins (exclusive `link()`). Same reply: `unchanged`. Different reply: `already_resolved`, with the reply already in place. Replaces the silent overwrite of candidate 2.
- Borrowed from candidate 1: `redactUrl` (values of sensitive parameters replaced), 0700 permissions on folders and 0600 on files.
- Borrowed from candidate 3: `source.trust` and the fencing rule: a comment with `untrusted` trust (future hosted version) is rendered as framed data, never as an instruction.
- Borrowed from candidate 3: the installer is a list of steps `{ satisfied, apply, revert }`, so `install` can run again with no effect and `uninstall` undoes each step. `doctor` replays `satisfied` and the host ping (candidate 1).
- Borrowed from candidate 4: the anchor text is never read from a sensitive field, and it is limited to 80 characters.
- Rejected: event log (candidates 1 and 3), too heavy for a single transition; one folder per annotation leaves room to add one later without a migration. `inbox/` queue for `clear` (candidate 4): a `clear` applied late erases notes created in the meantime.
- Added by the owner: two images per annotation (close-up of the area, and visible screen with the area framed), computed styles of the element, and source file when the framework exposes it in development mode.
- Owner's choices: native messaging rather than an HTTP server with a token; data in `~/.local/share/markspot`; masking of screenshots added after phase 1 (issue #22). The thumbnail before sending stays: the user sees what Claude will receive.
- Errors fixed: `commands` is a manifest key, not a permission. A `hub:<ws>/<project>` scope contains `/`: the scope goes through `scopeDir()`, which encodes it as a single folder name.

## Link from the extension to storage: native messaging

No process listens on the network, so there is no port to choose and no token to pass on, and two sessions cannot fight over a port. Chrome starts a single host (`markspot host`) per native port, which makes it the only writer of annotations. `allowed_origins` and the fixed extension ID (`key` in the manifest) do the authentication. The MCP servers (one per Claude session) talk to neither the host nor the extension: they read the folder and write only `resolution.json`. The host sees this file through `fs.watch` and pushes the state to the page.

Who writes what:

| File | Writer | When |
|---|---|---|
| `local/<id>/annotation.json`, `zone.png`, `context.png` | host | once, by `rename` from `.staging/<id>/` |
| `local/<id>/resolution.json` | an MCP server | once, exclusive `link()`; the first one wins |
| `local/<id>/ticket.json` | host | link to an issue, signed; replaced by `rename` when the person changes it. A computer follows it only if the same link is in its own `tickets/links/`, next to the key: a file of the share cannot say which link is the last one |
| `local/<id>/ticket-<mark>.<n>.json` | host | exclusive `link()` before a reply is added to the issue, then replaced with the account that adds it (signed, not named), then once it is there. A try that has not moved for 10 minutes, timed by the computer that looks at it, is followed by the next number, after a search on the issue. Its owner checks that it is still the last one before it adds anything |
| `tickets/` next to the key | host, `markspot linear` | never in the share: one file for each site turned on, link made here, try seen, and answer seen, gone or added, so nobody writes again what another process just changed |
| deletion of `local/<id>/` | an MCP server (`clear`) | `rename` to `.trash/`, then erased |

## Types (src/core/model.ts)

```ts
type Brand<T, B extends string> = T & { readonly __brand: B };

export type AnnotationId = Brand<string, "AnnotationId">; // ULID created by the extension; folder name, so parseAnnotationId blocks any traversal
export type ScopeId = Brand<string, "ScopeId">;           // "local" in phase 1; later "hub:<ws>/<project>", encoded by scopeDir()
export type IsoTime = Brand<string, "IsoTime">;           // ISO 8601 UTC
export type PageUrl = Brand<string, "PageUrl">;           // passed through redactUrl before storage
export type PageKey = Brand<string, "PageKey">;           // origin + path, derived, never stored
export type PageRect = Brand<Rect, "PageRect">;           // CSS px from the top of the document (stored)
export type ViewportRect = Brand<Rect, "ViewportRect">;   // CSS px from the window (capture only)
export type Png = Brand<string, "Png">;                   // base64 PNG, produced by capture.ts only

export type Author =
  | { kind: "user"; id: string; name: string }    // phase 1: { id: "local", name: "local" }
  | { kind: "agent"; id: string; name: string };  // phase 1: { id: "claude-code", name: "Claude" }

export type Source =
  | { kind: "extension"; trust: "owner" };         // hosted version: { kind: "hub-widget"; trust: "untrusted" }

export interface ElementAnchor {
  selector: string;                    // shortest unique CSS selector
  tag: string; role: string | null;
  text: string;                        // 80 characters at most, never read from a sensitive field
  attributes: Record<string, string>;  // id, class, name, data-*, aria-label, href (redactUrl); never value
  styles: ComputedStyles;              // real values, for visual problems
  sourceHint: SourceHint | null;       // source file if the framework exposes it, otherwise null
  styleOrigins?: StyleOrigin[];        // where the styles are written, 5 KB at most (src/core/style-origin.ts)
  screens?: ScreenStyles[];            // only when asked for: what changes at other widths, 5 KB at most (src/core/screens.ts)
  accessibility?: Accessibility;       // role, name, states, contrast, neighbors, 2 KB at most (src/core/accessibility.ts)
}

/** Fixed subset of getComputedStyle, a single list (STYLE_PROPS) from which the type is derived. */
export const STYLE_PROPS = [
  "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align",
  "color", "background-color", "border", "border-radius", "box-shadow", "opacity",
  "display", "position", "width", "height", "margin", "padding", "gap",
  "flex-direction", "justify-content", "align-items", "overflow", "z-index",
] as const;
export type ComputedStyles = Record<(typeof STYLE_PROPS)[number], string>;

/** Read in the page's MAIN world, in development mode only. The page can forge it:
 *  it is a hint for the search, never proof. */
export interface SourceHint {
  framework: "react" | "vue" | "svelte" | "angular";
  component: string | null;            // component name
  file: string | null;                 // path as the framework gives it (Vue __file, Svelte __svelte_meta)
  line: number | null;
  column: number | null;
}

/** Read in the page's style sheets by the overlay, without a request. Like SourceHint: a hint, never proof.
 *  Nothing for a sheet of another origin, nor for a rule under @container or @scope. */
export interface StyleOrigin {
  property: (typeof STYLE_PROPS)[number];
  name: string; value: string;         // the declaration as written: "padding-inline", "calc(var(--spacing) * 4)"
  selector: string;                    // the rule that wins; "element.style" for the style attribute
  file: string | null;                 // Vite's id, sourceURL, inline source map of one file, or the sheet's address
  chain: string[];                     // one line per variable: "--radius-md → var(--radius-base) → 6px"
}

/** Read in the same sheets, for another width. The browser evaluates the @media rules in empty, invisible frames of
 *  that width, inside the overlay: the page is not resized, and no screenshot is taken. Two readings are compared, the
 *  width of the note and the other one, never the computed styles. "debugger" would give a real rendering, for a permission too wide. */
export interface ScreenStyles {
  width: number;
  changes: { property: string; before: string | null; after: string | null }[]; // declared values, variables replaced; null: not set
  problem?: "partial" | "unread";      // partial: a sheet or a rule could not be read, or the list was cut
}

export interface Mark {
  kind: "element" | "region";          // a region keeps the smallest element that contains it
  anchor: ElementAnchor;
  rect: PageRect;
  rectInAnchor: Rect;                  // to put the pin back in place if the layout moves
}

export interface Viewport { width: number; height: number; devicePixelRatio: number; scrollX: number; scrollY: number }

export interface NewAnnotation {       // what the extension sends
  id: AnnotationId; scope: ScopeId; createdAt: IsoTime;
  author: Author; source: Source;
  page: { url: PageUrl; title: string };
  mark: Mark; viewport: Viewport;
  comment: string;                     // at least 1 character, no limit
  priority?: "blocker" | "polish";     // absent: normal, which is never written
  captures: {
    zone: CaptureMeta;                 // close-up: exactly the marked area
    context: CaptureMeta;              // whole visible screen, area framed, reduced to 1600 px wide at most
  };
}

export interface CaptureMeta { rect: PageRect; width: number; height: number; redactions?: Redaction[] } // redactions: painted rectangles, in image px
export type CaptureKind = keyof NewAnnotation["captures"]; // "zone" | "context": files zone.png and context.png

export interface Annotation extends NewAnnotation { schemaVersion: 1; seq: number } // seq = pin number, given by the host
export interface Resolution { schemaVersion: 1; annotationId: AnnotationId; resolvedAt: IsoTime; author: Author; reply: string; changes?: FileChange[]; project?: ProjectRef } // changes and project: dropped when read without a valid signature
export interface FileChange { path: string; op: "created" | "modified" | "deleted"; diff: string; after?: string | null } // after: sha256 of the file right after the fix
export interface Thread { annotation: Annotation; resolution: Resolution | null } // read model, never stored as is

export type ThreadState = "open" | "resolved";
export const stateOf = (t: Thread): ThreadState => (t.resolution ? "resolved" : "open"); // no stored state field

export function parseAnnotationId(raw: unknown): AnnotationId | null;
export function pageKeyOf(url: PageUrl): PageKey;
export function redactUrl(raw: string): PageUrl;  // token, key, code, secret, password, session, auth… -> "[masqué]"
export function scopeDir(scope: ScopeId): string; // a single safe folder name
```

## Native protocol (src/core/protocol.ts)

JSON frames with a 4-byte prefix (Chrome's format). 1 MB at most from the host to the extension: the PNG only goes the other way.

```ts
export type ExtensionToHost =
  | { type: "sync" }                                              // everything, then the changes
  | { type: "create"; annotation: NewAnnotation; pngs: Record<CaptureKind, Png> };

export type HostToExtension =
  | { type: "thread"; thread: Thread }                            // new or changed, idempotent
  | { type: "removed"; id: AnnotationId }
  | { type: "synced" }
  | { type: "created"; id: AnnotationId; seq: number }
  | { type: "rejected"; id: AnnotationId | null; reason: string };

export function parseExtensionMessage(raw: unknown): ExtensionToHost | null; // boundary: zod, sizes, id
```

## Storage (src/store/store.ts, the only module that touches the folder)

```ts
export interface StoreConfig { dataDir: string; scope: ScopeId } // ~/.config/markspot/config.json, otherwise ~/.local/share/markspot
export function loadConfig(): Promise<StoreConfig>;

export interface ThreadFilter { state?: ThreadState; urlPrefix?: string }
export interface ThreadReader {
  list(filter?: ThreadFilter): Promise<Thread[]>; // sorted by seq
  get(id: AnnotationId): Promise<Thread | null>;
  capture(id: AnnotationId, kind: CaptureKind): Promise<Uint8Array | null>;
}

export interface HostStore extends ThreadReader {   // given to the host only
  create(a: NewAnnotation, pngs: Record<CaptureKind, Uint8Array>): Promise<Thread>; // idempotent on a.id; both images or nothing
  watch(onChange: (c: ThreadChange) => void): { close(): void };
}
export interface AgentStore extends ThreadReader {  // given to the MCP servers only
  resolve(id: AnnotationId, reply: string, by: Author, work?: Pick<Resolution, "changes" | "project">): Promise<ResolveOutcome>;
  clear(filter: { state: ThreadState | "all"; urlPrefix?: string }): Promise<AnnotationId[]>; // state required
}

export type ThreadChange = { kind: "upserted"; thread: Thread } | { kind: "removed"; id: AnnotationId };
export type ResolveOutcome =
  | { kind: "resolved"; thread: Thread }
  | { kind: "unchanged"; thread: Thread }          // same reply already there
  | { kind: "already_resolved"; thread: Thread }   // another session replied first
  | { kind: "not_found" };

export function openHostStore(c: StoreConfig): Promise<HostStore>;   // empties .staging and .trash at startup
export function openAgentStore(c: StoreConfig): Promise<AgentStore>;
```

## MCP tools (src/mcp/server.ts, SDK v2 `@modelcontextprotocol/server`, zod 4)

| Tool | Input | Output | Hints |
|---|---|---|---|
| `markspot_list_annotations` | `state` (open by default, resolved, all), `url` (prefix), `priority`, `limit`, `offset` | paginated list: id, seq, state, priority, site origin, component (one word from the page, or null), comment (nothing else from the page) | read-only, idempotent |
| `markspot_get_annotation` | `id` | text (address, anchor, computed styles and where they are written, changes at other screen widths if attached, accessibility, source file if known, window, comment framed as data) + two PNG images (close-up, then context) | read-only, idempotent |
| `markspot_resolve_annotation` | `id`, `reply`, `changes` (optional: `path`, `diff`) | "Resolved #4", or the reply already in place | write, idempotent |
| `markspot_clear_annotations` | `state` (required), `url` | number deleted | destructive, idempotent |

## File tree

```
markspot/                       one npm package, one binary: markspot <mcp|host|install|uninstall|doctor>
├── package.json                bin -> dist/cli.js, no exports field
├── tsconfig.json  build.mjs    esbuild: dist/cli.js (node) + extension/dist/ (browser)
├── LICENSE  README.md  CLAUDE.md  .gitignore
├── src/
│   ├── core/model.ts           types, zod schemas, stateOf, pageKeyOf, redactUrl, scopeDir (pure)
│   ├── core/protocol.ts        extension <-> host messages, schemas, limits
│   ├── store/store.ts          only code that touches the data folder
│   ├── host/host.ts            native host: frames, origin check, handle(msg, store), watch -> push
│   ├── mcp/server.ts           the 4 markspot_* tools, renderThread
│   └── cli/cli.ts, install.ts  subcommands; steps { satisfied, apply, revert } and doctor
├── extension/
│   ├── manifest.json           MV3, fixed key, Alt+C command, permissions nativeMessaging, scripting, tabs, storage; no content_scripts
│   ├── icons/
│   └── src/
│       ├── background.ts       service worker: Alt+C, pause from the icon, reinjection on pages that have pins
│       ├── link.ts             native port, sync, cache per page, reconnection
│       ├── capture.ts          captureVisibleTab, close-up crop, context reduced and framed: only producer of Png
│       ├── source-hint.ts      function injected into the MAIN world: reads React, Vue, Svelte, Angular in development mode
│       └── overlay/            closed shadow root: highlight, selection, box, pins; anchor.ts (anchor and styles); design-review.ts (hard-coded values of the page, compared by core/design-review.ts); overlay.css
├── skill/SKILL.md              "fix my annotations"
└── tests/
    ├── unit/                   model, store (double creation, cut before rename, concurrent resolution), host (real frames)
    ├── fixtures/               page with a button, a link and a form field; small 127.0.0.1 server
    ├── e2e/                    connectOverCDP 9223: annotate; full loop annotate -> MCP reads -> fixes -> resolves -> pin resolved
    └── smoke-mcp.ts            stdio MCP client: tools listed with their hints
```

Outside the repository, written by `markspot install` and removed by `uninstall`: `~/.config/markspot/config.json`, the host launcher (absolute path of node), the `com.markspot.host.json` manifest in `~/.config/chrome-claude/NativeMessagingHosts/`, the extension (through `Extensions.loadUnpacked` on 9223, manual fallback in `chrome://extensions`), `claude mcp add --scope user markspot`, the `~/.claude/skills/markspot` link. The lines in `ROUTAGE.json`, `NAVIGATEUR.md` and `Projets/CLAUDE.md` are specific to this computer: done by hand, outside the installer of the open source project.

## Flow

1. Chrome starts. The service worker opens `connectNative`; Chrome starts `markspot host`, which checks the origin, opens the storage and answers the `sync` with all the annotations.
2. Alt+C: the service worker injects the overlay into the tab. Highlight on hover; click = element, drag = area. Only `isTrusted` events count.
3. The overlay records the anchor, the computed styles, the declarations behind them and the accessibility, worked out in the page because the browser's own tree needs the `debugger` permission; the service worker reads the source file hint in the MAIN world. The overlay hides and asks for the capture. The service worker makes a single `captureVisibleTab` and gets the close-up and the framed context from it.
4. The comment box shows the thumbnail (what Claude will receive). The user writes and confirms. If "Attach other screen sizes" is checked, the style sheets are read for each width at that moment.
5. Service worker -> host: `create`. The host writes to `.staging/<id>/`, then renames it to `local/<id>/`, and answers `created` with the number. The pin appears, in the open state.
6. In Claude Code: "fix my annotations". The skill calls `markspot_list_annotations`, then `markspot_get_annotation` (text + image) for each one.
7. Claude starts from the source file if it is given, otherwise finds it by the text, the attributes and the selector. It reads the visual problem from the two images and the computed styles, fixes it, reloads with the chrome-devtools MCP and captures the element.
8. `markspot_resolve_annotation`: the MCP server creates `resolution.json` (the first one wins).
9. The host sees the file (`fs.watch`) and pushes `thread` to the service worker, which updates the tabs of that page: the pin turns to "Resolved", and a click shows the reply.
10. Chrome closed: steps 6 to 8 still work; the next `sync` brings the display up to date.
11. "Undo this change": the host writes a note of the person with `undoes`, and the service worker sends it to the project of the resolution. `markspot_get_annotation` compares the sha256 of each file with the one kept after the fix, and tells Claude to apply the reverse diffs or to touch nothing. The MCP server itself never writes in the project.
12. Once the page is reloaded after a fix by an agent, opening Markspot (or a card) reads the element again as the note did (`anchor.ts`) and compares the two (`src/core/check.ts`): changed, the same, or not found. The result stays in the page's memory.

## Accepted trade-offs

- The capture "after" waits for the person to open Markspot on the reloaded page: taking it alone would need access to every site, and the extension only has `activeTab`.
- The check of a fix compares with the note's original state and only says whether something changed: what was expected is not declared anywhere. Only `width` and `height` are left out when the window differs.
- A node process lives as long as Chrome is open, in exchange for resolutions pushed to the page at once.
- Listing the notes reads O(n) files, with no index, in exchange for no shared file to lock.
- The sensitive parts are covered before the crop (issue #22): the overlay gives the rectangles (`masks.ts`), `capture.ts` paints them on the whole capture, and the note keeps the list of them (`redactions`). A secret with no known shape gets through: the thumbnail before sending lets you cancel.
- The tests read the overlay through `self.markspot.inspect(tabId)` in the service worker, since the shadow root is closed.

## Risks and first step

- The native message exchange is not proven yet on Chrome 157. Only `src/host/` and `extension/src/link.ts` know the transport: if the proof fails, the rest does not change.
- `Extensions.loadUnpacked` has only been tested in headless mode.
- Source file: Vue (`__vueParentComponent.type.__file`) and Svelte (`__svelte_meta.loc`) give the file and the line in development. React 19 removed `_debugSource`: it gives the component name, rarely the file. In production, no framework gives anything, and the search by text and attributes takes over.
- A page can forge the hint read in the MAIN world: it stays a hint, rendered to Claude as data.
- First step: a host reduced to an echo and a ten-line extension, to prove a `connectNative` round trip on the dedicated Chrome.

## Adding the extension: "External Extensions" study (issue #65)

Chrome can offer an extension at its next start when a program leaves a file (Linux, macOS) or a registry key (Windows) with its id and `external_update_url`. Decision: `markspot install` does not use it, and opens the store page instead. Sources: the Chrome documentation and the current Chromium code. Nothing was tried in a real browser.

- Linux, Chrome: only `/opt/google/chrome/extensions` and `/usr/share/google-chrome/extensions`, so root is needed, and Markspot never asks for sudo. Chrome then installs without asking.
- macOS: a folder of the user works. Chrome asks for a confirmation.
- Windows: the documentation gives `HKLM`, and the code also reads `HKCU`. Chrome asks for a confirmation.
- Brave: no documented path. The files read in its code do not replace those of Chromium. Its real behavior is not checked.
- An extension that the person removed is blocked, and does not come back this way.

The store page takes the same single click, without a restart or root, and in the same way on every system.
