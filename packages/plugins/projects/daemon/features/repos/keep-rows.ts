import { MAX_CHECKOUT_PATHS, type ProjectRepo } from '../../../contract/index.ts';

type FoundRepo = Omit<ProjectRepo, 'account'>;

const sorted = (values: Iterable<string>): string[] => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Every checkout a row stands for, `path` included. */
const checkoutsOf = (repo: Pick<ProjectRepo, 'path' | 'checkoutPaths'>): readonly string[] => [
  repo.path,
  ...(repo.checkoutPaths ?? []),
];

/**
 * What a scan that did not see everything (cut by time, a folder bound, a refusal) may keep of a saved row it found again: never
 * less than the row held. A walk that stopped early listed only the clones it reached, so taking its row whole would shrink
 * `checkoutPaths`, and a clone dropped from it starts with the host's identity. A found row that shares a checkout with a saved
 * row is that repository: it keeps the saved row's `path`, the union of both rows' checkouts and common directories (cut at
 * the same cap a scan cuts at) and the larger count. A finished scan is the truth and replaces rows as it always did; a repository
 * that really lost a clone is corrected by the next scan that sees everything.
 */
export const unshrunk = (saved: readonly ProjectRepo[], found: readonly FoundRepo[]): readonly FoundRepo[] =>
  found.map(repo => {
    const here = new Set(checkoutsOf(repo));
    const before = saved.find(row => checkoutsOf(row).some(checkout => here.has(checkout)));
    if (before === undefined) return repo;
    const checkouts = sorted(new Set([...checkoutsOf(before), ...here]));
    const commons = sorted(new Set([...(before.commonDirectories ?? []), ...(repo.commonDirectories ?? [])]));
    const { checkouts: _count, checkoutPaths: _paths, commonDirectories: _commons, ...rest } = repo;
    const count = Math.max(repo.checkouts ?? 1, before.checkouts ?? 1, checkouts.length);
    return {
      ...rest,
      path: before.path,
      ...(count < 2 ? {} : { checkouts: count, checkoutPaths: checkouts.slice(0, MAX_CHECKOUT_PATHS) }),
      ...(commons.length === 0 ? {} : { commonDirectories: commons.slice(0, MAX_CHECKOUT_PATHS) }),
    };
  });
