/**
 * The servers stored on this machine (`config/mcp/<name>.yaml`), whether or not anything uses them
 * (`GET /v1/mcp/stored`, `POST /v1/mcp/stored/:name/use`). The list shows what each would run by the same rule as adding
 * one; `use` changes only WHO GETS IT (the item's `everywhere` and the profile layers) or whether it is always loaded
 * (`pinned`), never what it runs.
 */
import { z } from 'zod';
import { MCP_ADOPT_PROFILES_MAX, McpAdoptCandidateSchema } from './adopt.ts';

const { command, args, url, env, headers, everywhere, profiles, blocked, name } = McpAdoptCandidateSchema.shape;
/** A keyed digest of the whole item as shown: a `use` carries it back, so a changed item is refused. */
const Etag = McpAdoptCandidateSchema.shape.id;

const McpStoredServerSchema = z.strictObject({
  name,
  etag: Etag,
  command,
  args,
  url,
  env,
  headers,
  everywhere,
  profiles,
  /** Why it cannot be turned on from here, in one sentence. */
  blocked,
  /** Its tools are always loaded (the item's `pinned` key). */
  pinned: z.boolean(),
  /** Where it came from, in a few words. Absent: it was added here. */
  origin: z.string().max(512).optional(),
});
export type McpStoredServer = z.infer<typeof McpStoredServerSchema>;

export const McpStoredListSchema = z.strictObject({
  servers: z.array(McpStoredServerSchema).max(1000),
  /** The profiles this machine has: what "Some profiles" offers. */
  profiles: z.array(name).max(MCP_ADOPT_PROFILES_MAX),
  /** Whether the Runtimes plugin is on: without it no ferret can use a server. */
  runtimes: z.boolean(),
});
export type McpStoredList = z.infer<typeof McpStoredListSchema>;

export const McpStoredUseRequestSchema = z.union([
  z.strictObject({ etag: Etag, everywhere: z.literal(true) }),
  z.strictObject({ etag: Etag, profiles: z.array(name).min(1).max(MCP_ADOPT_PROFILES_MAX) }),
  z.strictObject({ etag: Etag, off: z.literal(true) }),
  z.strictObject({ etag: Etag, pinned: z.boolean() }),
]);
export type McpStoredUseRequest = z.infer<typeof McpStoredUseRequestSchema>;

export const McpStoredUsedSchema = z.strictObject({
  name,
  everywhere: z.boolean(),
  profiles: z.array(name).max(MCP_ADOPT_PROFILES_MAX),
  /** Writes that wait for the owner to confirm, in sentences. Empty: everything is in effect. */
  held: z.array(z.string().max(2048)),
});
export type McpStoredUsed = z.infer<typeof McpStoredUsedSchema>;
