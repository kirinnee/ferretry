/** The wire of repository trust scopes: what the ask shows, what the person chooses, and the list of what they approved. */
import { z } from 'zod';
import { GITHUB_OWNER } from './trust.ts';

export const McpTrustScopeSchema = z.enum(['branch', 'repo', 'org']);
export type McpTrustScope = z.infer<typeof McpTrustScopeSchema>;

/** The one tap's context: which repository the ferret is in, whether something already covers it, and which scopes it may pick. */
export const McpApproveTrustSchema = z.strictObject({
  /** `host/owner/name`; absent for a folder with no origin (known by its folder alone, never part of an organization). */
  origin: z.string().max(512).optional(),
  branch: z.string().max(512).optional(),
  /** The GitHub organization of the origin, when it has one: what the organization scope would trust. */
  org: z.string().regex(GITHUB_OWNER).optional(),
  /** The widest scope that already covers this repository (a changed or added server asks inside it), when one does. */
  covered: McpTrustScopeSchema.optional(),
  /** The scopes that can be chosen here: branch needs a branch, org needs a GitHub origin. */
  scopes: z.array(McpTrustScopeSchema).min(1).max(3).readonly(),
  /** What the ask starts on: this repository, every branch and worktree; servers added later ride. Not yet confirmed by the owner. */
  defaultScope: McpTrustScopeSchema,
  defaultRides: z.boolean(),
  /** This server runs a file of the repository, so its approval is good only here (this checkout, this branch), whatever scope is picked. */
  placeOnly: z.literal(true).optional(),
  /** This server is a program that rides: it is started in an empty folder Ferretry keeps, not in the checkout, so it does not see the project's files. */
  neutral: z.literal(true).optional(),
});
export type McpApproveTrust = z.infer<typeof McpApproveTrustSchema>;

/** One approval as the list shows it. */
export const McpTrustItemSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{16}$/u),
  scope: McpTrustScopeSchema,
  /** The repository (`host/owner/name`, or its folder when it has no origin) or the organization. */
  label: z.string().min(1).max(4096),
  branch: z.string().max(512).optional(),
  /** The servers approved under it, by name. */
  servers: z.array(z.string().max(256)).max(1024).readonly(),
  /** Of those, the servers that run a file of the repository: each good only where it was approved. */
  placeOnly: z.array(z.string().max(256)).max(1024).readonly().optional(),
  rides: z.boolean(),
  at: z.iso.datetime({ offset: true }).optional(),
  /** Where a repository or branch approval that does not ride is good: the branch it was made on. */
  where: z.string().max(512).optional(),
  /** An organization only: whether it is in the allowlist now, or its addition waits for the owner's confirm. */
  org: z.enum(['active', 'waiting', 'absent']).optional(),
  /** What this approval can be narrowed to (`exact`: the approved digests stop riding to other branches and worktrees). */
  narrow: z
    .array(z.enum(['repo', 'branch', 'exact']))
    .max(3)
    .readonly(),
});
export type McpTrustItem = z.infer<typeof McpTrustItemSchema>;

export const McpTrustListSchema = z.strictObject({ items: z.array(McpTrustItemSchema).max(4096).readonly() });
export type McpTrustList = z.infer<typeof McpTrustListSchema>;

export const McpTrustRevokeRequestSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f]{16}$/u) });
export type McpTrustRevokeRequest = z.infer<typeof McpTrustRevokeRequestSchema>;

export const McpTrustNarrowRequestSchema = McpTrustRevokeRequestSchema.extend({
  to: z.enum(['repo', 'branch', 'exact']),
});
export type McpTrustNarrowRequest = z.infer<typeof McpTrustNarrowRequestSchema>;

export const McpTrustChangedSchema = z.strictObject({ changed: z.boolean() });
export type McpTrustChanged = z.infer<typeof McpTrustChangedSchema>;
