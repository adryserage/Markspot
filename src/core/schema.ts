// Validation of the data that enters the host or the MCP server: frames from the extension
// and files read back. Fields from the page are truncated rather than refused, so that
// an old note (trial version, without bounds) still gets through.
// Not imported by the extension: zod stays out of its bundle.

import { cleanAccessibility } from "./accessibility.ts";
import { cleanPageEvents } from "./page-events.ts";
import { MAX_CHANGES, MAX_DIFF_CHARS, isProjectPath, readDiff } from "./changes.ts";
import { cleanSourceHint } from "./source-hint.ts";
import { cleanScreens } from "./screens.ts";
import { cleanSteps } from "./steps.ts";
import { cleanStyleOrigins } from "./style-origin.ts";
import * as z from "zod/v4";
import type { AnnotationId, ScopeId } from "./model.ts";
import { MAX_STROKES, sanitizeStrokes } from "./drawing.ts";
import { ATTRIBUTES_MAX, ATTRIBUTE_NAME_MAX, PRIORITIES, STYLE_PROPS, VALUE_MAX } from "./model.ts";
import { AGENTS, WAKE_UPS } from "./protocol.ts";
import { MASK_REASONS } from "./secrets.ts";

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Fingerprint of a project's folder (projectOf, src/store/dispatch.ts). */
export const PROJECT_DIR = /^[0-9a-f]{12}$/;

const clip = (max: number) => z.string().transform((s) => s.slice(0, max));
const finite = z.number().finite();

export function parseAnnotationId(raw: unknown): AnnotationId | null {
  return typeof raw === "string" && ULID.test(raw) ? (raw as AnnotationId) : null;
}

const AnnotationIdSchema = z.string().regex(ULID).transform((s) => s as AnnotationId);

/** A scope becomes a folder name: only letters, digits, hyphen and dot are kept. */
export function scopeDir(scope: ScopeId): string {
  const safe = scope.replace(/[^A-Za-z0-9.-]/g, "_");
  if (safe === "" || safe.startsWith(".")) throw new Error(`invalid scope ${scope}`);
  return safe;
}

const RectSchema = z.object({ x: finite, y: finite, width: finite, height: finite });

const AuthorSchema = z.object({
  kind: z.enum(["user", "agent"]),
  id: clip(100),
  name: clip(100),
});

const StylesSchema = z
  .record(z.string(), z.string())
  .transform((all) => Object.fromEntries(STYLE_PROPS.map((p) => [p, (all[p] ?? "").slice(0, VALUE_MAX)])));

const AttributesSchema = z
  .record(z.string(), z.string())
  .transform((all) =>
    Object.fromEntries(
      Object.entries(all)
        .slice(0, ATTRIBUTES_MAX)
        .map(([k, v]) => [k.slice(0, ATTRIBUTE_NAME_MAX), v.slice(0, VALUE_MAX)]),
    ),
  );

/** Rectangles kept per image; beyond that, the image is covered all the same. */
const MAX_REDACTIONS = 100;

const CaptureMetaSchema = z.object({
  rect: RectSchema,
  width: finite,
  height: finite,
  redactions: z
    .array(z.object({ rect: RectSchema, reason: z.enum(MASK_REASONS) }))
    .transform((all) => all.slice(0, MAX_REDACTIONS))
    .optional(),
});

export const NewAnnotationSchema = z.object({
  id: AnnotationIdSchema,
  scope: z.literal("local"),
  createdAt: z.iso.datetime(),
  author: AuthorSchema,
  source: z.object({ kind: z.enum(["extension", "mcp"]), trust: z.literal("owner") }),
  page: z.object({ url: clip(2000), title: clip(300) }),
  mark: z.object({
    kind: z.enum(["element", "region"]),
    anchor: z.object({
      selector: clip(1000),
      tag: clip(40),
      role: clip(60).nullable(),
      text: clip(80),
      attributes: AttributesSchema,
      styles: StylesSchema,
      // A malformed hint never refuses the note: it becomes null.
      sourceHint: z.unknown().optional().transform((raw) => (raw === undefined ? undefined : cleanSourceHint(raw))),
      styleOrigins: z.unknown().optional().transform(cleanStyleOrigins),
      screens: z.unknown().optional().transform(cleanScreens),
      accessibility: z.unknown().optional().transform(cleanAccessibility),
    }),
    rect: RectSchema,
    rectInAnchor: RectSchema,
    drawing: z.array(z.unknown()).max(MAX_STROKES).optional().transform((raw) => (raw ? sanitizeStrokes(raw) : undefined)),
  }),
  viewport: z.object({ width: finite, height: finite, devicePixelRatio: finite, scrollX: finite, scrollY: finite }).optional(),
  comment: z.string().min(1),
  // An unknown priority never refuses the note: it reads as normal.
  priority: z.enum(PRIORITIES).optional().catch(undefined),
  captures: z.object({ zone: CaptureMetaSchema.optional(), context: CaptureMetaSchema.optional() }),
  // Malformed events never refuse the note: they are dropped.
  events: z.unknown().optional().transform((raw) => {
    const events = cleanPageEvents(raw);
    return events.length > 0 ? events : undefined;
  }),
  // The same for the steps.
  steps: z.unknown().optional().transform((raw) => {
    const steps = cleanSteps(raw);
    return steps.length > 0 ? steps : undefined;
  }),
  undoes: z.object({ id: AnnotationIdSchema, resolvedAt: z.iso.datetime() }).optional(),
});

export const AnnotationSchema = NewAnnotationSchema.extend({
  schemaVersion: z.literal(1),
  seq: z.number().int().positive(),
  revision: z.number().int().positive().optional(),
  updatedAt: z.iso.datetime().optional(),
});

const PathSchema = z.string().refine(isProjectPath, "path must be relative to the session's folder, with / and without ..");
const DiffSchema = z
  .string()
  .refine((diff) => readDiff(diff) !== null, "diff must be the unified diff of one file, with exact line counts in its @@ lines, and its --- and +++ lines (/dev/null for a file created or deleted)");
const underLimit = (changes: { diff: string }[]) => changes.reduce((sum, { diff }) => sum + diff.length, 0) <= MAX_DIFF_CHARS;
const TOO_LONG = `the diffs are over ${MAX_DIFF_CHARS} characters in all: omit changes`;

/** What Claude gives to markspot_resolve_annotation. */
export const ChangesInputSchema = z.array(z.strictObject({ path: PathSchema, diff: DiffSchema })).max(MAX_CHANGES).refine(underLimit, TOO_LONG);

export const ResolutionSchema = z.object({
  schemaVersion: z.literal(1),
  annotationId: AnnotationIdSchema,
  resolvedAt: z.iso.datetime(),
  author: AuthorSchema,
  reply: z.string().min(1),
  // Malformed, they are dropped: the reply stays.
  changes: z
    .array(z.object({ path: PathSchema, op: z.enum(["created", "modified", "deleted"]), diff: z.string(), after: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional() }))
    .min(1)
    .max(MAX_CHANGES)
    .refine(underLimit, TOO_LONG)
    .optional()
    .catch(undefined),
  project: z.object({ name: z.string().min(1).max(80), host: z.string().min(1).max(80), dir: z.string().regex(PROJECT_DIR) }).optional().catch(undefined),
});

/** <note>/ticket.json. */
export const TicketLinkSchema = z.object({ schemaVersion: z.literal(1), url: z.string().max(400), origin: z.string().max(2000), at: z.iso.datetime(), sig: z.string() });

/** tickets/links/<id>/<random>.json, next to the key: the link that the person made on this computer. */
export const TicketConsentSchema = TicketLinkSchema.omit({ sig: true });

/** <note>/ticket-<mark>.<n>.json: an answer is on its way to the ticket. by: with which account, once it may be there. sent: it is there. Both signed. */
export const TicketClaimSchema = z.object({ schemaVersion: z.literal(1), id: z.string().max(100), by: z.string().optional(), sent: z.string().optional() });

/** tickets/tries/<mark>.json, next to the key: since when, on the clock of this computer, the last try has not moved. */
export const TicketTrySchema = z.object({ schemaVersion: z.literal(1), n: z.number(), id: z.string(), at: z.number() });

/** tickets/sites/<sha256 of the origin>.json, next to the key: when this site was turned on. */
export const TicketSiteSchema = z.object({ schemaVersion: z.literal(1), origin: z.string(), at: z.iso.datetime() });

/** Highest number a message can have: nine digits, as the reader of turns/ accepts. */
export const TURNS_MAX = 999_999_999;

const UlidSchema = z.string().regex(ULID);

/** turns/<n>.json. The id names files: nothing else than a ULID gets through. */
export const TurnSchema = z.object({
  schemaVersion: z.literal(1),
  id: UlidSchema,
  annotationId: AnnotationIdSchema,
  n: z.number().int().positive().max(TURNS_MAX),
  at: z.iso.datetime(),
  author: AuthorSchema,
  text: z.string().min(1),
  captures: z.object({ zone: CaptureMetaSchema.optional(), context: CaptureMetaSchema.optional() }).optional(),
});

const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/).max(40 * 1024 * 1024);

export const ExtensionToHostSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ping"), requestId: z.number().int(), parts: z.boolean().optional() }),
  z.object({ type: z.literal("status"), requestId: z.number().int(), full: z.boolean() }),
  z.object({ type: z.literal("sync"), requestId: z.number().int() }),
  z.object({
    type: z.literal("create"),
    requestId: z.number().int(),
    annotation: NewAnnotationSchema,
    pngs: z.object({ zone: Base64Schema, context: Base64Schema }),
  }),
  z.object({ type: z.literal("turns"), requestId: z.number().int(), id: AnnotationIdSchema, after: z.number().int().nonnegative(), before: z.number().int().positive() }),
  z.object({ type: z.literal("capture"), requestId: z.number().int(), id: AnnotationIdSchema, original: z.boolean().optional() }),
  z.object({
    type: z.literal("edit"),
    requestId: z.number().int(),
    id: AnnotationIdSchema,
    comment: z.string().min(1),
    priority: z.enum(PRIORITIES).optional(),
  }),
  z.object({
    type: z.literal("clear"),
    requestId: z.number().int(),
    ids: z.array(AnnotationIdSchema),
    includeOpen: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("resolve"),
    requestId: z.number().int(),
    id: AnnotationIdSchema,
    reply: z.string().min(1),
  }),
  z.object({ type: z.literal("undo"), requestId: z.number().int(), id: AnnotationIdSchema, resolvedAt: z.iso.datetime(), comment: z.string().min(1) }),
  z.object({ type: z.literal("reopen"), requestId: z.number().int(), id: AnnotationIdSchema, resolvedAt: z.iso.datetime() }),
  z
    .object({
      type: z.literal("reply"),
      requestId: z.number().int(),
      id: AnnotationIdSchema,
      turnId: UlidSchema,
      resolvedAt: z.iso.datetime(),
      text: z.string().min(1),
      captures: z.object({ zone: CaptureMetaSchema, context: CaptureMetaSchema }).optional(),
      pngs: z.object({ zone: Base64Schema, context: Base64Schema }).optional(),
    })
    .refine((m) => (m.captures === undefined) === (m.pngs === undefined), "captures and pngs come together"),
  z.object({
    type: z.literal("send"),
    requestId: z.number().int(),
    ids: z.array(AnnotationIdSchema).min(1).max(500),
    /** As the tab gives it, whatever its length: the store masks it, then cuts it. */
    url: z.string(),
    to: z.string().min(1).max(80).optional(),
    /** Target computer: two folders with the same name on Linux and Windows stay two choices. */
    host: z.string().min(1).max(80).optional(),
    /** Target folder: two projects with the same name on one computer stay two choices. */
    dir: z.string().regex(PROJECT_DIR).optional(),
    /** Target agent: Claude Code and Codex in the same folder stay two choices. */
    agent: z.enum(AGENTS).optional(),
  }),
  z.object({ type: z.literal("listeners"), requestId: z.number().int(), url: z.string() }),
  z.object({ type: z.literal("getWakeUp"), requestId: z.number().int() }),
  z.object({ type: z.literal("setWakeUp"), requestId: z.number().int(), wakeUp: z.enum(WAKE_UPS) }),
  z.object({ type: z.literal("getDesktopSend"), requestId: z.number().int() }),
  z.object({ type: z.literal("setDesktopSend"), requestId: z.number().int(), on: z.boolean() }),
  z.object({ type: z.literal("getAlwaysListen"), requestId: z.number().int() }),
  z.object({ type: z.literal("setAlwaysListen"), requestId: z.number().int(), on: z.boolean() }),
  z.object({ type: z.literal("ticket"), requestId: z.number().int(), id: AnnotationIdSchema }),
  z.object({ type: z.literal("linkTicket"), requestId: z.number().int(), id: AnnotationIdSchema, address: z.string().max(2000).nullable() }),
  z.object({ type: z.literal("setTicketSync"), requestId: z.number().int(), id: AnnotationIdSchema, origin: z.string().max(2000), on: z.boolean() }),
]);

/** <dataDir>/settings.json. Any other content, or a wrong signature, reads as absent (wake-up "ask"). */
export const SettingsSchema = z.strictObject({ schemaVersion: z.literal(1), wakeUp: z.enum(WAKE_UPS), sig: z.string() });

/**
 * <dataDir>/features.json, separate from settings.json: 0.4.0 reads settings.json strictly and
 * would set the wake-up back to "ask" on an unknown key. Any other content reads as "off".
 */
export const FeaturesSchema = z.strictObject({ schemaVersion: z.literal(1), desktopSend: z.boolean(), sig: z.string() });

/** <dataDir>/listening.json, a third file for the same reason: 0.6.0 reads features.json strictly. */
export const ListeningSchema = z.strictObject({ schemaVersion: z.literal(1), alwaysListen: z.boolean(), sig: z.string() });
