/**
 * THE PURE HALF OF THE GITHUB STEP (B5-19 S9): which GitHub repos a scan found, what Git accounts proposes for them, and the
 * one line each owner reads as — ready, set up a push key, connect as someone, or pick. No I/O; the section draws it.
 */
import type { ProjectRepo } from '../../../contract/index.ts';
import type { GitAccountRow } from '../create-project/accounts-api.ts';
import { accountHasKeys } from '../create-project/accounts-api.ts';
import { type OwnerCheck, type OwnerRow, ownerKey, type ProposalRepo } from './owner-map-api.ts';

const GITHUB_ADDRESS = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/u;

/** The GitHub repos a scan found, as the proposal asks about them (once each, with the nickname their remote used). */
export const proposalRepos = (repos: readonly ProjectRepo[]): readonly ProposalRepo[] => {
  const seen = new Set<string>();
  const out: ProposalRepo[] = [];
  for (const repo of repos) {
    const match = repo.provider === 'github' && repo.remote !== undefined ? GITHUB_ADDRESS.exec(repo.remote) : null;
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const key = `${ownerKey(match[1])}/${match[2].toLowerCase()}@${repo.via ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ owner: match[1], name: match[2], ...(repo.via === undefined ? {} : { alias: repo.via }) });
  }
  return out;
};

/** Where one owner stands. */
type LineState =
  | { readonly kind: 'ready'; readonly account: GitAccountRow }
  | { readonly kind: 'needs-key'; readonly account: GitAccountRow }
  /** GitHub says who this key is, but that account is not connected here: connect it, as exactly that login. */
  | { readonly kind: 'connect'; readonly login: string }
  /** Nobody could be named for this owner: the person picks one of the connected accounts. */
  | { readonly kind: 'pick' };

export interface OwnerLine {
  readonly key: string;
  readonly owner: string;
  readonly via: string;
  readonly repos: number;
  readonly state: LineState;
  /** Why the host could not say who it signs in as, in the daemon's words. */
  readonly problem?: string;
}

const GITHUB_HOST = 'github.com';

/** The rows the proposal could not give (it failed, or has not come back): every owner is a pick. */
export const fallbackRows = (repos: readonly ProposalRepo[]): readonly OwnerRow[] => {
  const rows = new Map<string, OwnerRow>();
  for (const repo of repos) {
    const via = repo.alias ?? GITHUB_HOST;
    const key = `${ownerKey(repo.owner)}@${via}`;
    const was = rows.get(key);
    rows.set(key, { owner: was?.owner ?? repo.owner, repos: (was?.repos ?? 0) + 1, via });
  }
  return [...rows.values()];
};

export interface LineInputs {
  readonly rows: readonly OwnerRow[];
  readonly accounts: readonly GitAccountRow[];
  /** What the person picked for an owner (by owner key). */
  readonly picks: Readonly<Record<string, string>>;
  /** The machine's owner map as it is now (owner → account id). */
  readonly map: Readonly<Record<string, string>>;
}

/** One line per owner and nickname. A pick wins over the proposal, which wins over what the map already says. */
export const ownerLines = ({ rows, accounts, picks, map }: LineInputs): readonly OwnerLine[] => {
  const mapped = new Map(Object.entries(map).map(([owner, id]) => [ownerKey(owner), id]));
  const byId = new Map(accounts.map(account => [account.id, account]));
  return rows.map(row => {
    const key = ownerKey(row.owner);
    const id = picks[key] ?? row.accountId ?? mapped.get(key);
    const byLogin =
      row.login === undefined
        ? undefined
        : accounts.find(account => account.login.toLowerCase() === row.login?.toLowerCase());
    const account = (id === undefined ? undefined : byId.get(id)) ?? byLogin;
    const state: LineState =
      account !== undefined
        ? { kind: accountHasKeys(account) ? 'ready' : 'needs-key', account }
        : row.login !== undefined
          ? { kind: 'connect', login: row.login }
          : { kind: 'pick' };
    return {
      key: `${key}@${row.via}`,
      owner: row.owner,
      via: row.via,
      repos: row.repos,
      state,
      ...(row.problem === undefined ? {} : { problem: row.problem.message }),
    };
  });
};

/** The account a line names, if it has one. */
const lineAccount = (line: OwnerLine): GitAccountRow | undefined =>
  line.state.kind === 'ready' || line.state.kind === 'needs-key' ? line.state.account : undefined;

/** "Use these" is for when every owner has an account. */
export const canUse = (lines: readonly OwnerLine[]): boolean =>
  lines.length > 0 && lines.every(line => lineAccount(line) !== undefined);

/** What "Use these" writes: owner → account, and the accounts to link (the one with the most repos first). */
export const choices = (
  lines: readonly OwnerLine[],
): { readonly owners: Readonly<Record<string, string>>; readonly accounts: readonly string[] } => {
  const owners: Record<string, string> = {};
  const weight = new Map<string, number>();
  for (const line of lines) {
    const account = lineAccount(line);
    if (account === undefined) continue;
    owners[line.owner] = account.id;
    weight.set(account.id, (weight.get(account.id) ?? 0) + line.repos);
  }
  return { owners, accounts: [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id) };
};

/** The accounts to link: the ones already linked keep their place, then the new ones. */
export const linkedAfter = (current: readonly string[] | undefined, chosen: readonly string[]): readonly string[] => [
  ...new Set([...(current ?? []), ...chosen]),
];

const plural = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

/** "4 of 4 repos" (or "1 repo" when the owner is all there is). */
export const shareLine = (repos: number, total: number): string =>
  repos === total ? `${plural(repos, 'repo')}` : `${repos.toLocaleString('en-US')} of ${plural(total, 'repo')}`;

/** One host's check as a sentence the person reads while it runs. */
export const checkLine = (check: OwnerCheck): string =>
  check.state !== 'done'
    ? `Checking ${check.alias}…`
    : check.login !== undefined
      ? `${check.alias} signs in as @${check.login}`
      : `Couldn't check ${check.alias}: ${check.problem?.message ?? 'GitHub did not say who it is.'}`;

/** Honest about what skipping means today (the push check itself is not built yet). */
export const SKIP_LINE = 'Until you set this up, ferrets here push with your own SSH setup, unchecked.';
export const NO_GITHUB_LINE = "No GitHub repos here. You can set this later in the project's settings.";
