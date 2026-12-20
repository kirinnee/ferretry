/**
 * `state/mcp/catalog.json`: what a person decided about the merged MCP catalog (docs/mcp-scopes.md › The merged catalog,
 * › Trust scopes). No secret and no definition: only names, switch values, repository identities and digests.
 *
 * - `grants`: what the person approved, by grant id (`mcpGrantId`). One grant is one SCOPE of trust — this branch of one
 *   repository, every branch and worktree of one repository, or every repository of a GitHub organization — holding the
 *   SHA-256 of each repository server approved under it (`servers`, by name). A server runs only at a digest that was
 *   approved: an added one and a changed one both ask. `rides` (on by default) is whether an approved digest is good in the
 *   scope's other places (other branches, worktrees, clones, an organization's other repositories); off, it is good only
 *   where it was approved (`via`: that clone, that branch). An organization grant only counts while the organization is in
 *   the allowlist (`config/mcp-trust.yaml`), and an organization's approvals always ride.
 * - `files` / `waiting`: the repository harness files the person approved, and the ferrets waiting for such an approval (docs/repo-trust.md).
 * - `projects` / `ferrets`: the on/off switches, by project root and by ferret id, each a map of the row's switch key
 *   (`global/<name>`, `personal/<name>`, `repo/<repository>/<name>`) to `true` (on) or `false` (off). A ferret's own
 *   switch outranks its project's; a key nobody set is on.
 */
import { z } from 'zod';
import { RepoFilesApprovalSchema, RepoFilesWaitingSchema } from './repo-files.ts';
import { McpScreenApprovalSchema, McpScreenBindingSchema } from './screens.ts';

const Switches = z.record(z.string().min(1).max(1024), z.boolean());

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
const ServerName = z.string().min(1).max(256);

/**
 * Which repository a folder is: `key` is what two folders are compared by (the normalized origin, or `local:<common dir>`
 * for a folder with no origin), `common` is git's common directory (every worktree of one clone shares it), `top` the real path
 * of the work tree (a listed worktree of `common`; absent for a folder git does not know), `origin` the
 * normalized origin as `host/owner/name` and `branch` the checked-out branch (none when detached).
 */
export const McpRepoIdentitySchema = z.strictObject({
  key: z.string().min(1).max(4096),
  common: z.string().min(1).max(4096),
  top: z.string().min(1).max(4096).optional(),
  origin: z.string().min(1).max(512).optional(),
  branch: z.string().min(1).max(512).optional(),
});
export type McpRepoIdentity = z.infer<typeof McpRepoIdentitySchema>;

const GrantBody = {
  /** The folder the person tapped in, so a grant can be narrowed to it later. */
  via: McpRepoIdentitySchema,
  servers: z.record(ServerName, Sha256),
  /** Servers that run a file of the repository (docs/mcp-scopes.md › Trust scopes): good only at the place each was approved, keyed `<place>:<name>`. */
  placed: z.record(z.string().min(1).max(1024), Sha256).optional(),
  at: z.iso.datetime({ offset: true }),
};

export const McpGrantSchema = z.discriminatedUnion('scope', [
  z.strictObject({
    scope: z.literal('branch'),
    repo: z.string().min(1).max(4096),
    branch: z.string().min(1).max(512),
    rides: z.boolean(),
    ...GrantBody,
  }),
  z.strictObject({ scope: z.literal('repo'), repo: z.string().min(1).max(4096), rides: z.boolean(), ...GrantBody }),
  z.strictObject({ scope: z.literal('org'), org: z.string().min(1).max(64), ...GrantBody }),
]);
export type McpGrant = z.infer<typeof McpGrantSchema>;

export const McpCatalogStateFileSchema = z.strictObject({
  format: z.literal(1),
  grants: z.record(z.string().regex(/^[0-9a-f]{16}$/u), McpGrantSchema),
  projects: z.record(z.string().min(1).max(4096), Switches),
  ferrets: z.record(z.string().min(1).max(256), Switches),
  /** Screen approvals belong to one logical catalog entry and record its complete definition. Missing means OFF. */
  screens: z.record(Sha256, McpScreenApprovalSchema).default({}),
  /** Original identities at launch, by the names the harness sees. Persists across daemon restarts. */
  screenBindings: z.record(z.string().min(1).max(256), z.record(ServerName, McpScreenBindingSchema)).default({}),
  /**
   * The repository harness files the person approved (docs/repo-trust.md), by `<claude|codex>\n<repository key>`: every
   * approved set (digest and the entries it covered), newest last. One approval covers the repository, every branch and
   * worktree of it; a set that reads differently asks again.
   */
  files: z.record(z.string().min(1).max(4096), z.array(RepoFilesApprovalSchema).max(16)).default({}),
  /** Ferrets whose start was refused until those files are approved, by ferret id; an approval starts them again. */
  waiting: z.record(z.string().min(1).max(256), RepoFilesWaitingSchema).default({}),
});
export type McpCatalogStateFile = z.infer<typeof McpCatalogStateFileSchema>;

export const EMPTY_MCP_CATALOG_STATE: McpCatalogStateFile = {
  format: 1,
  grants: {},
  projects: {},
  ferrets: {},
  screens: {},
  screenBindings: {},
  files: {},
  waiting: {},
};
