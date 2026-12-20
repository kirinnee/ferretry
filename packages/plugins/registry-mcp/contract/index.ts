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

export const McpRegistryCacheSchema = z.strictObject({
  /** When the last read that reached the end STARTED: the next incremental read asks for what changed after it. */
  since: z.string().min(1).max(40),
  /** When the whole list was last read from its first page. */
  fullAt: z.number().int().nonnegative(),
  /** When the list was last asked at all. */
  checkedAt: z.number().int().nonnegative(),
  rows: z.array(McpRegistryCachedRowSchema).max(MCP_REGISTRY_MAX_ROWS),
});
export type McpRegistryCache = z.infer<typeof McpRegistryCacheSchema>;

/**
 * What was read last, so a restart asks only for what changed. A cache: it can be deleted at any time and the list is
 * read in full again; a damaged one reads as empty.
 */
export const McpRegistryCacheFile = defineState({
  name: 'cache',
  path: 'cache.json',
  store: 'json',
  format: 1,
  schema: McpRegistryCacheSchema,
  maxBytes: 24 * 1024 * 1024,
  onDamaged: { narrower: 'a damaged cache reads as empty, so the list is read in full again' },
});
