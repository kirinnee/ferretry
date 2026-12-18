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

/** Why a server's approval is good only here: it runs a program in the repository folder, and that folder’s files differ in every other place. */
export const TRUST_PLACE_ONLY =
  'This server runs a program in this folder, whose files can change what it does, so the approval is good only on this branch of this checkout. Whatever you pick below, it asks again on another branch, worktree or repository.';

/** Why a program that rides does not see the checkout: it is started in an empty folder Ferretry keeps. */
export const TRUST_NEUTRAL =
  'This server runs in an empty folder Ferretry keeps, not in your checkout, so it does not see your project’s files and no file of this repository can change what runs. A server that needs your project’s files will not work this way: it names a path in the repository, and then it asks again in every place.';

/** The scopes the ask offers: a repository an organization already covers can also be trusted by itself, never narrower than that here. */
export const trustChoices = (trust: McpApproveTrust): readonly McpTrustScope[] =>
  trust.covered === 'org' ? trust.scopes.filter(scope => scope !== 'branch') : trust.scopes;

/** What the ask starts on: the default scope when it can be picked here, else the first that can. */
export function trustPickFor(trust: McpApproveTrust): TrustPick {
  // A repository an organization already covers starts on joining that trust, as before; "this repository only" is the other choice.
  if (trust.covered === 'org') return { scope: 'org', rides: true };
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

/** The same choices, for a repository the organization already covers. */
export const TRUST_ORG_COVERED_TITLE: Readonly<Partial<Record<McpTrustScope, string>>> = {
  org: 'Like the rest of the organization',
  repo: 'This repository only',
};

export function trustOrgCoveredHelp(scope: McpTrustScope, trust: McpApproveTrust, root: string): string {
  return scope === 'org'
    ? `Every repository of ${trust.org ?? 'the organization'}, like the rest of your trust in it.`
    : `Only ${repoName(trust, root)}, on every branch and worktree. Other repositories of ${trust.org ?? 'the organization'} still ask.`;
}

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
