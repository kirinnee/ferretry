/**
 * Which approvals cover a repository server (docs/mcp-scopes.md › Trust scopes). Pure: the grants and the allowlist in,
 * answers out; nothing is read or written here.
 *
 * An approval is of ONE definition: a server (by name) at one digest. A server is live only when a cover holds exactly that
 * digest — an ADDED server and a CHANGED one both ask, in every scope, whether riding is on or off.
 *
 * What a SCOPE decides is where an approved digest is good. `branch`: this repository on this branch. `repo`: this
 * repository on any branch, in any worktree or second clone. `org`: any repository whose origin is GitHub and owned by the
 * organization, while the organization is in the allowlist. "Rides on trust" (a grant's `rides`, on by default) is whether
 * the approved digest travels to those other places; OFF, it is good only where it was approved (that clone, that branch),
 * and anywhere else the repository asks again.
 */
import { sha256Hex, type McpGrant, type McpRepoIdentity, type McpTrustScope } from '../../../contract/index.ts';
import { githubOwner } from './repo-identity.ts';

/** One approval that covers a repository. */
export interface Cover {
  readonly id: string;
  readonly scope: McpTrustScope;
  readonly rides: boolean;
  /** The approved digest of each server, by name. */
  readonly servers: Readonly<Record<string, string>>;
  /** The approved digest of each server that runs a repository file, by `<place>:<name>`: good only at that place. */
  readonly placed: Readonly<Record<string, string>>;
}

const hash = (...parts: readonly string[]): string => sha256Hex(parts.join('\n')).slice(0, 16);

/** The id the organization's grant is kept under. */
export const orgGrantId = (org: string): string => hash('org', org.toLowerCase());

/** The place an approval was made: this clone, this branch. */
const placeOf = (via: McpRepoIdentity): string => `${via.common}\n${via.branch ?? ''}`;

/** What a place-only approval is filed under: this checkout of this clone, on this branch, then the server's name. */
const placedKey = (via: McpRepoIdentity, name: string): string =>
  `${hash(placeOf(via), via.top ?? via.common)}:${name}`;

const atPlace = (via: McpRepoIdentity, here: McpRepoIdentity): boolean =>
  via.common === here.common && via.branch === here.branch;

/**
 * The id a grant is kept under. The same scope of the same repository is one grant; an approval that does not ride is also
 * one PLACE (a clone and a branch), so approving it somewhere else is a grant of its own and never widens the first.
 */
export function grantIdOf(scope: McpTrustScope, via: McpRepoIdentity, rides: boolean, org?: string): string {
  if (scope === 'org') return orgGrantId(org ?? '');
  return hash(scope, via.key, scope === 'branch' ? (via.branch ?? '') : '', rides ? '' : placeOf(via));
}

/** The id of an existing grant. */
export const idOfGrant = (grant: McpGrant): string =>
  grantIdOf(
    grant.scope,
    grant.via,
    grant.scope === 'org' ? true : grant.rides,
    grant.scope === 'org' ? grant.org : undefined,
  );

const WIDTH: Readonly<Record<McpTrustScope, number>> = { org: 0, repo: 1, branch: 2 };

/** Every approval that covers this repository now, the widest first. */
export function coversOf(
  grants: Readonly<Record<string, McpGrant>>,
  identity: McpRepoIdentity,
  orgs: readonly string[],
): readonly Cover[] {
  const covers: Cover[] = [];
  const owner = githubOwner(identity.origin)?.toLowerCase();
  if (owner !== undefined && orgs.some(org => org.toLowerCase() === owner)) {
    const id = orgGrantId(owner);
    covers.push({
      id,
      scope: 'org',
      rides: true,
      servers: grants[id]?.servers ?? {},
      placed: grants[id]?.placed ?? {},
    });
  }
  for (const [id, grant] of Object.entries(grants)) {
    if (grant.scope === 'org' || grant.repo !== identity.key) continue;
    if (grant.scope === 'branch' && grant.branch !== identity.branch) continue;
    if (!grant.rides && !atPlace(grant.via, identity)) continue;
    covers.push({
      id,
      scope: grant.scope,
      rides: grant.rides,
      servers: grant.servers,
      placed: grant.placed ?? {},
    });
  }
  return covers.sort((a, b) => WIDTH[a.scope] - WIDTH[b.scope]);
}

/**
 * Whether some cover holds exactly this definition of the server. A server that runs a repository file (`here` is the place it
 * is asked about) is held only to an approval made at that place; it never rides.
 */
export const serverCovered = (
  covers: readonly Cover[],
  name: string,
  digest: string,
  here?: McpRepoIdentity,
): boolean =>
  here === undefined
    ? covers.some(cover => cover.servers[name] === digest)
    : covers.some(cover => cover.placed[placedKey(here, name)] === digest);

/** What a person chose at the tap. */
export interface Approval {
  readonly identity: McpRepoIdentity;
  readonly scope: McpTrustScope;
  /** The organization (organization scope). */
  readonly org?: string;
  readonly rides: boolean;
  readonly name: string;
  readonly digest: string;
  /** The server runs a file of the repository: its approval is good only at the place it was made. */
  readonly placeOnly?: boolean;
  readonly at: string;
}

export class TrustRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TrustRefusal';
  }
}

/** Which scopes this identity may be approved at. */
export function scopesFor(identity: McpRepoIdentity): readonly McpTrustScope[] {
  return [
    ...(identity.branch === undefined ? [] : (['branch'] as const)),
    'repo' as const,
    ...(githubOwner(identity.origin) === undefined ? [] : (['org'] as const)),
  ];
}

/** The grants with this approval put in; the grant it went into, and whether anything changed. */
export function approveInto(
  grants: Readonly<Record<string, McpGrant>>,
  approval: Approval,
): { readonly grants: Readonly<Record<string, McpGrant>>; readonly id: string; readonly changed: boolean } {
  const { identity, scope } = approval;
  if (scope === 'branch' && identity.branch === undefined)
    throw new TrustRefusal(
      'mcp_trust_no_branch',
      'This folder is not on a branch, so there is no branch to trust. Pick the repository instead.',
    );
  const owner = githubOwner(identity.origin);
  if (scope === 'org' && (owner === undefined || owner.toLowerCase() !== (approval.org ?? '').toLowerCase()))
    throw new TrustRefusal(
      'mcp_trust_no_org',
      'This repository does not come from a GitHub organization, so there is no organization to trust.',
    );
  const id = grantIdOf(scope, identity, approval.rides, approval.org);
  const before = grants[id];
  const base = {
    via: before?.via ?? identity,
    servers:
      approval.placeOnly === true ? { ...before?.servers } : { ...before?.servers, [approval.name]: approval.digest },
    ...(approval.placeOnly === true
      ? { placed: { ...before?.placed, [placedKey(identity, approval.name)]: approval.digest } }
      : before?.placed === undefined
        ? {}
        : { placed: before.placed }),
    at: before?.at ?? approval.at,
  };
  const grant: McpGrant =
    scope === 'org'
      ? { scope, org: (approval.org as string).toLowerCase(), ...base }
      : scope === 'repo'
        ? { scope, repo: identity.key, rides: approval.rides, ...base }
        : { scope, repo: identity.key, branch: identity.branch as string, rides: approval.rides, ...base };
  return { grants: { ...grants, [id]: grant }, id, changed: JSON.stringify(before) !== JSON.stringify(grant) };
}
