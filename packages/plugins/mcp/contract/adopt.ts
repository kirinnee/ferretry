/**
 * Adopting a server this machine already declares somewhere (`GET` and `POST /v1/mcp/servers/adopt`; the MCP first run).
 * The daemon reads the declaration itself: a request names a row of the list and a layer, never a definition and never a
 * value. No answer here carries a key, a header's value, or a variable's value that is kept secret.
 */
import { ITEM_NAME_PATTERN } from '@ferretry/std';
import { z } from 'zod';

export const MCP_ADOPT_PROFILES_MAX = 64;

const ITEM_CHECK_PREFIX = 'item:';

/**
 * What `POST /v1/mcp/check` takes to test an added server, whether or not a runtime has been written with it yet. It is
 * made from the digest of the server AS SHOWN to the person (an `added` row's id, or an add's `check`), so a server
 * changed since then is not started.
 */
export const checkIdOfItem = (digest: string): string => `${ITEM_CHECK_PREFIX}${digest}`;

/** The digest a check id names, if it names an added server. */
export const itemOfCheckId = (id: string): string | undefined =>
  id.startsWith(ITEM_CHECK_PREFIX) ? id.slice(ITEM_CHECK_PREFIX.length) : undefined;

/** Where an adopted server lands: every ferret, or the profiles the person picks. */
export const McpAdoptLayerSchema = z.enum(['global', 'personal']);
export type McpAdoptLayer = z.infer<typeof McpAdoptLayerSchema>;

const Name = z.string().min(1).max(256);
const Shown = z.string().max(8192);
const CandidateId = z.string().regex(/^[a-f0-9]{64}$/u);

/** One server that can be added, or whose layer can be changed, as the person sees it BEFORE saying yes. */
export const McpAdoptCandidateSchema = z.strictObject({
  /** A keyed digest of the whole declaration: a file edited after the list was read no longer matches. */
  id: CandidateId,
  name: Name,
  /**
   * `repo`: a repository's own file. `ferret`: written inside a runtime. `host`: in a tool's own setup on this machine.
   * `added`: already an MCP server here.
   */
  from: z.enum(['repo', 'ferret', 'host', 'added']),
  file: z.string().max(4096).optional(),
  repo: Name.optional(),
  /** The full program and arguments, or the full address. A part that may hold a key is hidden. */
  command: Shown.optional(),
  args: z.array(Shown).max(256).optional(),
  url: Shown.optional(),
  /** Its variables. A value is here only when it stays plain; absent, it is kept secret and never sent. */
  env: z.array(z.strictObject({ name: Name, value: Shown.optional() })).max(256),
  /** The NAMES of its headers: their values are kept secret and never sent. */
  headers: z.array(Name).max(256),
  /** Already on for every ferret. */
  everywhere: z.boolean(),
  /** The profiles that carry it already. */
  profiles: z.array(Name).max(MCP_ADOPT_PROFILES_MAX),
  /** Why it cannot be added, in one sentence. Absent: it can. */
  blocked: z.string().max(1024).optional(),
});
export type McpAdoptCandidate = z.infer<typeof McpAdoptCandidateSchema>;

export const McpAdoptListSchema = z.strictObject({
  candidates: z.array(McpAdoptCandidateSchema).max(1000),
  /** The profiles this machine has: what "Personal" offers. */
  profiles: z.array(Name).max(MCP_ADOPT_PROFILES_MAX),
  problems: z.array(z.string().max(1024)).max(100),
});
export type McpAdoptList = z.infer<typeof McpAdoptListSchema>;

export const McpAdoptRequestSchema = z.strictObject({
  id: CandidateId,
  layer: McpAdoptLayerSchema,
  profiles: z.array(Name).max(MCP_ADOPT_PROFILES_MAX).optional(),
  /** Another name for the server (and so for its secrets), when its own name is taken. */
  name: z.string().regex(ITEM_NAME_PATTERN, 'letters, digits and single dashes, at most 64').optional(),
});
export type McpAdoptRequest = z.infer<typeof McpAdoptRequestSchema>;

export const McpAdoptedSchema = z.strictObject({
  name: Name,
  layer: McpAdoptLayerSchema,
  /** The profiles that carry it now (`personal`). */
  profiles: z.array(Name),
  /** The NAMES of the secrets its environment reads. */
  secrets: z.array(Name),
  /** Nothing changed: it was there already. */
  unchanged: z.boolean(),
  /** What `POST /v1/mcp/check` takes to test the server as this yes added it. Absent while a write waits. */
  check: z.string().max(128).optional(),
  /** Writes that wait for the owner to confirm, in sentences. Empty: everything is in effect. */
  held: z.array(z.string().max(2048)),
});
export type McpAdopted = z.infer<typeof McpAdoptedSchema>;
