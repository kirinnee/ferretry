/**
 * THE OFFICIAL MCP REGISTRY AS A PUBLIC LIST (RG-4): https://registry.modelcontextprotocol.io, read by this machine in the
 * background and searched through Find like any other list. It is OFF until the person adds it (Settings › Registries ›
 * Add › MCP Registry, or `PUT /v1/registry-mcp/added`); its rows are never signed by a person.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

export const REGISTRY_MCP = 'registry-mcp';

/** The key this list takes on the `registry.find-sources` hook, and so its list id in Find. */
export const MCP_REGISTRY_LIST_ID = 'mcp-registry';

/** The one host this plugin may reach. */
export const MCP_REGISTRY_HOST = 'registry.modelcontextprotocol.io';

/** The one fixed address of the list: the registry's own, versioned API. */
export const MCP_REGISTRY_URL = `https://${MCP_REGISTRY_HOST}/v0.1/servers`;

/** The most rows the API gives a page. */
export const MCP_REGISTRY_PAGE_SIZE = 100;

/** `GET /v1/registry-mcp`, and what `PUT /v1/registry-mcp/added` takes. */
export const McpRegistryAddedSchema = z.strictObject({ added: z.boolean() });
export type McpRegistryAdded = z.infer<typeof McpRegistryAddedSchema>;

/**
 * `GET /v1/registry-mcp`: where the list stands. `off`: not added. `reading`: the first read is running (`rows` so far; it
 * goes on when the person leaves). `on`: read, with when. `failed`: the last read did not work, with why; older rows stay.
 */
export const McpRegistryStatusSchema = z.strictObject({
  added: z.boolean(),
  state: z.enum(['off', 'reading', 'on', 'failed']),
  rows: z.number().int().nonnegative(),
  readAt: z.string().max(40).optional(),
  note: z.string().max(280).optional(),
});
export type McpRegistryStatus = z.infer<typeof McpRegistryStatusSchema>;

/** `POST /v1/registry-mcp/offers`: what the list offers, read once before it is added. A person's act; nothing is kept. */
export const MCP_REGISTRY_OFFERS_PATH = '/v1/registry-mcp/offers' as const;
/** The most servers one will-install look names, and so the size of the one page it asks for. */
export const MCP_REGISTRY_OFFERS_SHOWN = 10;

/**
 * What the list offers today, from its first small page only: `read` with the servers named (and `more` when the list goes
 * on past them), or `unavailable` with why. A sample, never the catalog that adding reads.
 */
export const McpRegistryOffersSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('read'),
    offers: z
      .array(z.strictObject({ name: z.string().min(1).max(200), version: z.string().min(1).max(64).optional() }))
      .max(MCP_REGISTRY_OFFERS_SHOWN),
    more: z.boolean(),
  }),
  z.strictObject({ state: z.literal('unavailable'), sentence: z.string().min(1).max(280) }),
]);
export type McpRegistryOffers = z.infer<typeof McpRegistryOffersSchema>;

/** Whether the person added the list. Absent means no. */
export const McpRegistrySwitch = defineState({
  name: 'switch',
  path: 'switch.json',
  store: 'json',
  format: 1,
  schema: McpRegistryAddedSchema,
  maxBytes: 1024,
  // A damaged switch reads as "not added": the list stays off until the person adds it again.
  onDamaged: { narrower: 'a damaged switch reads as not added, so nothing is read from the list' },
});

/** The most rows kept. Past it the newest-read rows are not kept and the list says so. */
export const MCP_REGISTRY_MAX_ROWS = 150_000;

/** One row as the cache keeps it: `[name, description, version]`, each already cut to Find's bounds; `''` is "not given". */
export const McpRegistryCachedRowSchema = z.tuple([
  z.string().min(1).max(200),
  z.string().max(280),
  z.string().max(64),
]);
export type McpRegistryCachedRow = z.infer<typeof McpRegistryCachedRowSchema>;

/** The most rows one cache part holds, so no step of writing or reading the cache is more than a thousand rows. */
export const MCP_REGISTRY_PART_ROWS = 1_000;

/** One part of the kept rows. A part is written once and never changed: a changed part is written under a new name. */
export const McpRegistryCachePartSchema = z.strictObject({
  rows: z.array(McpRegistryCachedRowSchema).max(MCP_REGISTRY_PART_ROWS),
});
export type McpRegistryCachePart = z.infer<typeof McpRegistryCachePartSchema>;

/** A part's file name (`cache/<name>.json`): the part's place and the instant it was written. */
export const McpRegistryPartNameSchema = z.string().regex(/^p[0-9]{1,4}-[0-9]{1,16}$/u);

/**
 * The small file written LAST that names the parts of one whole cache. A set of parts with no head naming them (a write
 * that stopped half way) is never read, and is removed by the next write.
 */
export const McpRegistryCacheHeadSchema = z.strictObject({
  /** When the last read that reached the end STARTED: the next incremental read asks for what changed after it. */
  since: z.string().min(1).max(40),
  /** When the whole list was last read from its first page. */
  fullAt: z.number().int().nonnegative(),
  /** When the list was last asked at all. */
  checkedAt: z.number().int().nonnegative(),
  parts: z
    .array(
      z.strictObject({ name: McpRegistryPartNameSchema, rows: z.number().int().min(1).max(MCP_REGISTRY_PART_ROWS) }),
    )
    .max(Math.ceil(MCP_REGISTRY_MAX_ROWS / MCP_REGISTRY_PART_ROWS) + 64),
});
export type McpRegistryCacheHead = z.infer<typeof McpRegistryCacheHeadSchema>;

/**
 * What was read last, so a restart asks only for what changed: a head file and the parts it names. A cache: it can be
 * deleted at any time and the list is read in full again; a damaged one reads as empty.
 */
export const McpRegistryCacheHeadFile = defineState({
  name: 'cache-head',
  path: 'cache-head.json',
  store: 'json',
  format: 1,
  schema: McpRegistryCacheHeadSchema,
  maxBytes: 64 * 1024,
  onDamaged: { narrower: 'a damaged cache reads as empty, so the list is read in full again' },
});

export const McpRegistryCachePartFile = defineState({
  name: 'cache-part',
  path: 'cache/*.json',
  store: 'json',
  format: 1,
  schema: McpRegistryCachePartSchema,
  maxBytes: 1024 * 1024,
  onDamaged: { narrower: 'a damaged part reads as no cache, so the list is read in full again' },
});
