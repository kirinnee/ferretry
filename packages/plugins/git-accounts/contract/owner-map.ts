/**
 * The owner map and its proposal (B5-19 S6): which connected Git account acts for which GitHub owner.
 *
 * Two parts, both public facts only (an owner name, a login, an account id, an alias): the machine file
 * `config/git-owners.yaml` (`owners: { <GitHubOwner>: <accountId> }`), and a proposal job that reads who each SSH alias
 * signs in as, so a project's wizard can offer "AtomiCloud → adelphi-liong" in one press.
 */
import { z } from 'zod';
import { GitAccountIdSchema } from './wire.ts';

/** A GitHub user or organization name: 1 to 39 letters, digits or hyphens, never starting with a hyphen. */
export const GitHubOwnerSchema = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u, 'a GitHub owner is letters, digits and hyphens');
/** A repository name under an owner. */
export const GitHubRepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/u, 'a GitHub repository name is letters, digits, dots, hyphens and underscores');

/** Owner names are matched without case: `AtomiCloud` and `atomicloud` are one owner. */
export const ownerKey = (owner: string): string => owner.toLowerCase();

/** The most owners a map holds (one machine, a handful of organizations). */
export const GIT_OWNERS_MAX = 200;

/** `config/git-owners.yaml`. Two keys that differ only by case name one owner twice, so they are refused. */
export const GitOwnersSchema = z.strictObject({
  owners: z
    .record(GitHubOwnerSchema, GitAccountIdSchema)
    .default({})
    .refine(
      owners => Object.keys(owners).length <= GIT_OWNERS_MAX,
      `a map holds at most ${String(GIT_OWNERS_MAX)} owners`,
    )
    .refine(
      owners => new Set(Object.keys(owners).map(ownerKey)).size === Object.keys(owners).length,
      'an owner is named once; names are matched without case',
    ),
});
export type GitOwners = z.infer<typeof GitOwnersSchema>;

const normalized = (owners: GitOwners | undefined): ReadonlyMap<string, string> =>
  new Map(Object.entries(owners?.owners ?? {}).map(([owner, account]) => [ownerKey(owner), account]));

/**
 * Every change of the map is a loosening: it decides whose token and key a ferret pushes with, so a change by anyone but
 * the owner waits for the owner's confirm (a hand edit is held; the owner's own write through the app or `fy` is not).
 * Each entry says in plain words what moved. Case alone is not a change.
 */
export function gitOwnersLoosens(before: GitOwners | undefined, after: GitOwners | undefined): readonly string[] {
  const was = normalized(before);
  const now = normalized(after);
  const shown = (owner: string): string =>
    Object.keys(after?.owners ?? {}).find(name => ownerKey(name) === owner) ??
    Object.keys(before?.owners ?? {}).find(name => ownerKey(name) === owner) ??
    owner;
  return [...new Set([...was.keys(), ...now.keys()])].flatMap(owner => {
    const from = was.get(owner);
    const to = now.get(owner);
    if (from === to) return [];
    if (to === undefined) return [`${shown(owner)} no longer has a Git account that acts for it`];
    return [
      from === undefined
        ? `${shown(owner)} would be pushed to as ${to}`
        : `${shown(owner)} would be pushed to as ${to} instead of ${from}`,
    ];
  });
}

// ─── the proposal ─────────────────────────────────────────────────────────────────────────────────────────────────

/** An SSH host name as written in a remote (`github-atomi`, `github.com`): never starts with a hyphen, so it can never be read as an option. */
export const SshAliasSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u, 'an SSH host is letters, digits, dots, hyphens and underscores');

/** The host a remote without a nickname uses. */
export const GITHUB_SSH_HOST = 'github.com';

/** The most repositories, and the most different SSH hosts, one proposal takes. */
export const PROPOSAL_MAX_REPOS = 500;
export const PROPOSAL_MAX_ALIASES = 16;

/** `POST /v1/git-accounts/owner-map/proposals`: the repositories found, and the SSH host each remote used (absent: github.com). */
export const OwnerProposalRequestSchema = z.strictObject({
  repos: z
    .array(
      z.strictObject({
        owner: GitHubOwnerSchema,
        name: GitHubRepoNameSchema,
        alias: SshAliasSchema.optional(),
      }),
    )
    .min(1)
    .max(PROPOSAL_MAX_REPOS),
});
export type OwnerProposalRequest = z.infer<typeof OwnerProposalRequestSchema>;

/** Why an alias could not say who it is, in a closed set the screen can word. */
export const OWNER_PROBLEM_CODES = [
  'needs_passphrase',
  'denied',
  'deploy_key',
  'not_github',
  'host_key',
  'unreachable',
  'timed_out',
  'unclear',
] as const;
export const OwnerProblemSchema = z.strictObject({
  code: z.enum(OWNER_PROBLEM_CODES),
  /** Plain words for the person, one short sentence. */
  message: z.string().min(1).max(300),
});
export type OwnerProblem = z.infer<typeof OwnerProblemSchema>;

/** One SSH host's check: the progress the screen shows while the proposal runs. */
export const OwnerCheckSchema = z.strictObject({
  alias: SshAliasSchema,
  state: z.enum(['waiting', 'checking', 'done']),
  /** The GitHub login GitHub greeted the key as. Only once `done`, and only when it could be read. */
  login: z.string().min(1).max(100).optional(),
  problem: OwnerProblemSchema.optional(),
});
export type OwnerCheck = z.infer<typeof OwnerCheckSchema>;

/**
 * One owner reached through one SSH host. `accountId` is the connected account whose login is `login`; a `login` with no
 * `accountId` is a person who has not connected that account here yet. `problem` is the host's problem, when it had one.
 */
export const OwnerRowSchema = z.strictObject({
  owner: GitHubOwnerSchema,
  login: z.string().min(1).max(100).optional(),
  accountId: GitAccountIdSchema.optional(),
  repos: z.number().int().min(1).max(PROPOSAL_MAX_REPOS),
  via: SshAliasSchema,
  problem: OwnerProblemSchema.optional(),
});
export type OwnerRow = z.infer<typeof OwnerRowSchema>;

export const OwnerProposalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

/** `rows` stay empty until `status` is `done`; `checks` show each host as it is read. */
export const OwnerProposalSchema = z.strictObject({
  id: OwnerProposalIdSchema,
  status: z.enum(['running', 'done']),
  checks: z.array(OwnerCheckSchema).max(PROPOSAL_MAX_ALIASES),
  rows: z.array(OwnerRowSchema).max(PROPOSAL_MAX_REPOS),
});
export type OwnerProposal = z.infer<typeof OwnerProposalSchema>;
