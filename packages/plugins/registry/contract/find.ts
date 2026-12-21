/**
 * FIND (https://ferretry-registry.pages.dev/add-and-find/): one search over many lists, one page at a time.
 *
 * Two shapes, two owners (and, for one row, where it opens: `GET /v1/registry-find/:id`):
 * - what a LIST hands the index (`RegistryFindSources`: a public list is its own small plugin), and
 * - what a SEARCH answers (`RegistryFindAnswerSchema`: `GET /v1/registry-find`).
 *
 * Everything a list writes is OUTSIDE TEXT. A list hands raw strings; the index cuts them to the bounds here and takes
 * out control, invisible and text-direction characters before it stores them, so an answer carries only plain, bounded
 * lines. They are shown as text: never run, never rendered as markup.
 *
 * Page sizes follow the kernel's Find contract (`@ferretry/kernel/contract` `find.ts`): 50 rows by default, 200 at most,
 * and a cursor a client passes back as given.
 */
import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { RegistryPublishedKindSchema } from './items/package.ts';
import { DaemonIdSchema, InstantSchema } from './wire/foreign.ts';
import { HIDDEN_IN_LINE, SharedRegistryIdSchema, SharedRegistryItemIdSchema } from './wire/shared-registry.ts';
import type { RegistryMcpSetup, RegistryReviewEntry } from './wire/index.ts';
export {
  HIDDEN_IN_LINE,
  holdsCredential,
  RegistryMcpSetupSchema,
  type RegistryMcpSetup,
} from './wire/shared-registry.ts';
export type { RegistryReviewEntry } from './wire/shared-registry-review.ts';

export const REGISTRY_FIND_DEFAULT_LIMIT = 50;
export const REGISTRY_FIND_MAX_LIMIT = 200;
export const REGISTRY_FIND_MAX_LISTS = 128;
export const REGISTRY_FIND_QUERY_MAX_LENGTH = 200;
export const REGISTRY_FIND_NAME_MAX_LENGTH = 200;
export const REGISTRY_FIND_SUMMARY_MAX_LENGTH = 280;
export const REGISTRY_FIND_VERSION_MAX_LENGTH = 64;
export const REGISTRY_FIND_KEY_MAX_LENGTH = 512;
export const REGISTRY_FIND_CURSOR_MAX_LENGTH = 2_048;

/** One line a person reads: bounded, not blank, and nothing in it they cannot see. */
const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(text => text.trim() === text && !HIDDEN_IN_LINE.test(text), 'one plain line with nothing hidden in it');

export const RegistryFindListIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u, 'invalid list id');
export type RegistryFindListId = z.infer<typeof RegistryFindListIdSchema>;

/** An item's id in this machine's index: the same list and key give the same id again after a rebuild. */
export const RegistryFindItemIdSchema = z.string().regex(/^fit_[A-Za-z0-9_-]{22}$/u, 'invalid item id');
export type RegistryFindItemId = z.infer<typeof RegistryFindItemIdSchema>;

/**
 * Whose list it is. `yours` is a registry this machine publishes. `joined` is someone else's registry, joined or
 * followed. `public` is a public list, which no person signed. (Registries joined with a code on a PHONE are listed by
 * the phone itself, which merges them into the same screen.)
 */
export const RegistryFindListTypeSchema = z.enum(['yours', 'joined', 'public']);
export type RegistryFindListType = z.infer<typeof RegistryFindListTypeSchema>;

/**
 * `ready`: read and current. `late`: the last good read is old, or one is still running; its older rows are shown.
 * `failed`: the last read did not work; any rows shown are from an older read. No state ever holds up the other lists.
 */
export const RegistryFindListStateSchema = z.enum(['ready', 'late', 'failed']);
export type RegistryFindListState = z.infer<typeof RegistryFindListStateSchema>;

export const RegistryFindListSchema = z.strictObject({
  id: RegistryFindListIdSchema,
  name: line(80),
  type: RegistryFindListTypeSchema,
  state: RegistryFindListStateSchema,
  /** The last read that worked; absent when none has yet. */
  readAt: InstantSchema.optional(),
  /** Why it is late or failed, as one sentence in this machine's own words. */
  note: line(280).optional(),
});
export type RegistryFindList = z.infer<typeof RegistryFindListSchema>;

export const RegistryFindItemSchema = z.strictObject({
  id: RegistryFindItemIdSchema,
  kind: RegistryPublishedKindSchema,
  name: line(REGISTRY_FIND_NAME_MAX_LENGTH),
  summary: line(REGISTRY_FIND_SUMMARY_MAX_LENGTH).optional(),
  /** The newest version the list offers, as the list writes it. */
  version: line(REGISTRY_FIND_VERSION_MAX_LENGTH).optional(),
  list: z.strictObject({ id: RegistryFindListIdSchema, name: line(80), type: RegistryFindListTypeSchema }),
  /** Signed by a person's daemon. A public list's items are not. */
  signed: z.boolean(),
  /** Already installed (downloaded) here. */
  installed: z.boolean(),
  /** Installed, and the list offers a newer version. */
  update: z.boolean(),
  /** An MCP server with screens. */
  screens: z.boolean(),
});
export type RegistryFindItem = z.infer<typeof RegistryFindItemSchema>;

/** The query string of `GET /v1/registry-find`. A field left out does not narrow. */
export const RegistryFindQuerySchema = z.strictObject({
  /** Ranked: exact name, then starts-with, then text matches. */
  q: z.string().max(REGISTRY_FIND_QUERY_MAX_LENGTH).optional(),
  kind: RegistryPublishedKindSchema.optional(),
  list: RegistryFindListIdSchema.optional(),
  /** Only what is installed here. */
  installed: z.literal('true').optional(),
  limit: z.coerce.number().int().min(1).max(REGISTRY_FIND_MAX_LIMIT).default(REGISTRY_FIND_DEFAULT_LIMIT),
  cursor: z.string().min(1).max(REGISTRY_FIND_CURSOR_MAX_LENGTH).optional(),
});
export type RegistryFindQuery = z.infer<typeof RegistryFindQuerySchema>;

/** One page. */
export const RegistryFindAnswerSchema = z.strictObject({
  items: z.array(RegistryFindItemSchema).max(REGISTRY_FIND_MAX_LIMIT),
  /** Pass back as `cursor` for the next page; absent on the last. */
  next: z.string().min(1).max(REGISTRY_FIND_CURSOR_MAX_LENGTH).optional(),
  /** Every list that was asked, whether or not it has a row on this page: the filter chips and the late banner. */
  lists: z.array(RegistryFindListSchema).max(REGISTRY_FIND_MAX_LISTS),
  /** The index is still being built (first start, or rebuilt after damage), so results may be missing. */
  indexing: z.boolean(),
});
export type RegistryFindAnswer = z.infer<typeof RegistryFindAnswerSchema>;

// ── one row, and where it opens ──────────────────────────────────────────────────────────────────

/**
 * Which sheet shows a row, and what that sheet needs. A closed set. A row of a registry (yours, or one you downloaded
 * from) names the item by the same reference an install is made from. A public list's row names its list and the list's
 * own key: the key is an opaque name for whoever reads that list, never an address, never something to fetch or show.
 */
export const RegistryFindOpenSchema = z.discriminatedUnion('sheet', [
  z.strictObject({
    sheet: z.literal('shared-item'),
    publisher: DaemonIdSchema,
    registryId: SharedRegistryIdSchema,
    itemId: SharedRegistryItemIdSchema,
    version: z.number().int().positive().optional(),
  }),
  z.strictObject({
    sheet: z.literal('public-item'),
    list: RegistryFindListIdSchema,
    key: line(REGISTRY_FIND_KEY_MAX_LENGTH),
  }),
]);
export type RegistryFindOpen = z.infer<typeof RegistryFindOpenSchema>;

/** `GET /v1/registry-find/:id`. `open` absent: there is nothing to open yet. 404: the index no longer has the row. */
export const RegistryFindOpenedSchema = z.strictObject({
  item: RegistryFindItemSchema,
  open: RegistryFindOpenSchema.optional(),
});
export type RegistryFindOpened = z.infer<typeof RegistryFindOpenedSchema>;

// ── what a list hands the index ──────────────────────────────────────────────────────────────────

/** One item as a list tells it: raw outside text, which the index bounds and cleans. */
export interface RegistryFindEntry {
  /** Unique inside the list and the same on every read. */
  readonly key: string;
  readonly kind: z.infer<typeof RegistryPublishedKindSchema>;
  readonly name: string;
  readonly summary?: string;
  readonly version?: string;
  readonly screens?: boolean;
}

export interface RegistryFindSourcePage {
  readonly entries: readonly RegistryFindEntry[];
  /** Absent on the last page. */
  readonly next?: string;
}

/** A pure interpretation of one exact version; no list plugin receives a fetching capability. */
export type RegistryFindRead =
  | {
      readonly kind: 'setup';
      readonly name: string;
      readonly version: string;
      readonly itemName: string;
      readonly setup: RegistryMcpSetup;
      readonly source: { readonly url: string; readonly namespace: string; readonly revision: string };
      /** When the list says this version was published; left out when it does not say. */
      readonly publishedAt?: string;
      /** Suggestions are review text only, never silently inserted into the setup. */
      readonly review: readonly RegistryReviewEntry[];
    }
  | { readonly kind: 'gone' | 'changed' | 'cannot-express' | 'unreachable'; readonly sentence: string };

export interface RegistryFindReader {
  address(key: string, version: string): string;
  parse(bytes: Uint8Array): RegistryFindRead;
}

/**
 * One list. The index reads it in the background, page by page, under its own time and size limits, into a new copy that
 * replaces the old one only when the last page arrived. A search never calls a list and never waits on one. A plugin
 * that is off provides nothing, so its rows go.
 */
export interface RegistryFindSource {
  /** Absent means on. A throw means off; inactive lists are hidden immediately. */
  active?(): boolean;
  /** The words a person sees: "MCP Registry". */
  readonly name: string;
  readonly type: RegistryFindListType;
  /** Stop when `signal` aborts. A throw marks the list `failed` and keeps the older copy. */
  page(cursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage>;
  /** Registry fetches at most 2 MiB in 20 s, using the compiled-in owner's exact declared network hosts. */
  readonly read?: RegistryFindReader;
}

/** Each list's plugin takes its list id as the key. */
export const RegistryFindSources = defineHook('registry.find-sources', {
  mode: 'provide',
  key: RegistryFindListIdSchema,
  value: z.custom<RegistryFindSource>(),
});
