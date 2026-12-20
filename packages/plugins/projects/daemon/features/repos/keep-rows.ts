import { MAX_CHECKOUT_PATHS, type ProjectRepo } from '../../../contract/index.ts';

type FoundRepo = Omit<ProjectRepo, 'account'>;

const sorted = (values: Iterable<string>): string[] => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Every checkout a row stands for, `path` included. */
const checkoutsOf = (repo: Pick<ProjectRepo, 'path' | 'checkoutPaths'>): readonly string[] => [
  repo.path,
  ...(repo.checkoutPaths ?? []),
];

/** What a row says about where its repository came from: a scan that reached only one clone may not have read all of it. */
const METADATA = ['remote', 'provider', 'rootCommits', 'via', 'viaPort'] as const;

/** The entries of `saved` first, then the ones of `found` that are new, cut at the cap, then sorted: a saved entry is never evicted. */
const admitted = (saved: readonly string[], found: readonly string[]): string[] =>
  sorted([...new Set([...saved, ...found])].slice(0, MAX_CHECKOUT_PATHS));

/**
 * What a scan that did not see everything (cut by time, a folder bound, a refusal) may keep of a saved row it found again: never
 * less than the row held. A walk that stopped early listed only the clones it reached, so taking its row whole would shrink
 * `checkoutPaths`, and a clone dropped from it starts with the host's identity. A found row that shares a checkout with ONE saved
 * row, which no other found row shares, is that repository: it keeps the saved row's `path`, the union of both rows' checkouts and
 * common directories (the saved ones admitted first, the new ones after, then cut at the cap a scan cuts at) and the larger
 * count; what the saved row says of the remote (`remote`, `provider`, `rootCommits`, the SSH nickname `via` and its port) stays
 * unless the found row has its own value; fewer than two known paths keep the count and leave `checkoutPaths` out, the row stays valid and incomplete. When the
 * grouping is ambiguous (one saved row several found rows share, or one found row several saved rows) the saved rows stay exactly
 * as they are and those found rows are dropped: a scan that sees everything records the split. A finished scan is the truth and
 * replaces rows as it always did; a repository that really lost a clone is corrected by the next scan that sees everything.
 */
export const unshrunk = (saved: readonly ProjectRepo[], found: readonly FoundRepo[]): readonly FoundRepo[] => {
  const shares = (
    a: Pick<ProjectRepo, 'path' | 'checkoutPaths'>,
    b: Pick<ProjectRepo, 'path' | 'checkoutPaths'>,
  ): boolean => {
    const there = new Set(checkoutsOf(b));
    return checkoutsOf(a).some(checkout => there.has(checkout));
  };
  return found.flatMap((repo): FoundRepo[] => {
    const matches = saved.filter(row => shares(row, repo));
    const [before] = matches;
    if (before === undefined) return [repo];
    if (matches.length > 1 || found.filter(other => shares(before, other)).length > 1) return [];
    const checkouts = [...new Set([...checkoutsOf(before), ...checkoutsOf(repo)])];
    const paths = admitted(checkoutsOf(before), checkoutsOf(repo));
    const commons = admitted(before.commonDirectories ?? [], repo.commonDirectories ?? []);
    const { checkouts: _count, checkoutPaths: _paths, commonDirectories: _commons, ...rest } = repo;
    const count = Math.max(repo.checkouts ?? 1, before.checkouts ?? 1, checkouts.length);
    const remembered = Object.fromEntries(
      METADATA.flatMap(key => (before[key] === undefined ? [] : [[key, before[key]]])),
    );
    return [
      {
        ...remembered,
        ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
        path: before.path,
        ...(count < 2 ? {} : { checkouts: count }),
        ...(count < 2 || paths.length < 2 ? {} : { checkoutPaths: paths }),
        ...(commons.length === 0 ? {} : { commonDirectories: commons }),
      },
    ];
  });
};
