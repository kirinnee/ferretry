/**
 * Words and defaults for repository trust (docs/mcp-scopes.md › Trust scopes): what each scope is called, what the ask starts
 * on, and how an approval reads in Settings. No wire, no screen.
 */
import type { McpApproveTrust, McpTrustItem, McpTrustScope } from '../../contract/index.ts';

/** What a person picks at the ask, and what rides along. */
export interface TrustPick {
  readonly scope: McpTrustScope;
  readonly rides: boolean;
}

export const TRUST_SCOPE_TITLE: Readonly<Record<McpTrustScope, string>> = {
  branch: 'This branch only',
  repo: 'Every branch and worktree',
  org: 'Everything under the organization',
};

/** The repository as a person knows it: where it comes from, else the folder. */
export const repoName = (trust: McpApproveTrust, root: string): string => trust.origin ?? root;

/** One plain sentence under each choice. */
export function trustScopeHelp(scope: McpTrustScope, trust: McpApproveTrust, root: string): string {
  if (scope === 'branch')
    return `Just ${trust.branch ?? 'this branch'} of ${repoName(trust, root)}. Good for a stranger’s branch.`;
  if (scope === 'repo') return `All of ${repoName(trust, root)}, now and later. Good for your own repository.`;
  return `Every repository of ${trust.org ?? 'the organization'} on GitHub, now and later. It joins your trusted organizations; you confirm that at the machine if it asks.`;
}

/** What the ask starts on: the default scope when it can be picked here, else the first that can. */
export function trustPickFor(trust: McpApproveTrust): TrustPick {
  return {
    scope: trust.scopes.includes(trust.defaultScope) ? trust.defaultScope : (trust.scopes[0] as McpTrustScope),
    rides: trust.defaultRides,
  };
}

/** The scope a repository is already trusted at, in words. */
export const TRUST_COVERED: Readonly<Record<McpTrustScope, string>> = {
  branch: 'this branch',
  repo: 'every branch and worktree of it',
  org: 'its whole organization',
};

/** An approval's scope, in words, for Settings. */
export function trustItemScope(item: McpTrustItem): string {
  if (item.scope === 'branch') return `Branch ${item.branch ?? ''}`.trim();
  return item.scope === 'repo' ? 'Every branch and worktree' : 'Every repository of the organization';
}

/** Where an approved server is good, in words. */
export function trustItemRides(item: McpTrustItem): string {
  if (item.scope === 'org') return 'approved servers run in every repository of it';
  if (item.rides) return 'approved servers also run on its other branches and worktrees';
  return `approved servers run only where you approved them${item.where === undefined ? '' : ` (${item.where})`}`;
}

/** Whether an organization approval is doing anything yet. */
export function trustItemState(item: McpTrustItem): string | undefined {
  if (item.org === 'waiting') return 'Waiting for your confirm at the machine. Nothing runs on it yet.';
  if (item.org === 'absent') return 'Not on your trusted organizations list, so it covers nothing.';
  return undefined;
}

export const TRUST_NARROW_LABEL: Readonly<Record<'repo' | 'branch' | 'exact', string>> = {
  repo: 'Only this repository',
  branch: 'Only the branch it was made on',
  exact: 'Only where I approved it',
};
