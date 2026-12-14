import type { SuggestionsAnswer } from '../../contract/index.ts';
import type { RecentProjectOption } from './discoveries.ts';
import { baseName, normalizeProjectPath } from './folders.ts';

/** One line of the one "Suggested" list: a folder the daemon found, or one a ferret used that the scan did not reach. */
export interface SuggestedRow {
  readonly path: string;
  readonly name: string;
  /** A repository, a plain folder holding repositories, or a folder ferrets used that nothing else said anything about. */
  readonly kind: 'repo' | 'folder' | 'recent';
  /** How many repositories it holds; 0 for a `recent` folder (nobody looked inside). */
  readonly repoCount: number;
  readonly repoNames: readonly string[];
  readonly ferretsRan: boolean;
  /** When a ferret last used it, when the ferret list said. */
  readonly lastActivity?: string;
}

const isAtOrUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * ONE list from two sources: what the daemon suggests (a scan of the home, and the folders ferrets were started in) and the
 * folders the ferret list shows ferrets in. A ferret folder inside a suggestion marks it ("ferrets ran here") instead of
 * being a second row; one the daemon did not reach stands as its own row. A folder put off ("Not now") is in neither. Put off is
 * EXACT: that folder, and the checkouts a put-off suggestion folded (the answer's `folded`), and what is inside those; a folder
 * that only sits above others hides none of them. `dismissedHere` is every folder this page said "Not now" to and the daemon
 * took, kept for the page's life, so a folder the daemon no longer lists (a removed checkout it cannot resolve) still stays gone.
 *
 * `null` when neither source was read, which is "not known", never "nothing to suggest".
 */
export const suggestedRows = (
  answer: SuggestionsAnswer | null,
  recents: readonly RecentProjectOption[] | null,
  dismissedHere: readonly string[] = [],
): readonly SuggestedRow[] | null => {
  if (answer === null && recents === null) return null;
  const exact = new Set([...(answer?.dismissed ?? []), ...dismissedHere].map(normalizeProjectPath));
  const folded = (answer?.folded ?? []).map(normalizeProjectPath);
  const putOff = (path: string): boolean => exact.has(path) || folded.some(checkout => isAtOrUnder(path, checkout));
  const rows: SuggestedRow[] = (answer?.suggestions ?? []).map(suggestion => ({
    path: suggestion.path,
    name: suggestion.name,
    kind: suggestion.kind,
    repoCount: suggestion.repoCount,
    repoNames: suggestion.repoNames,
    ferretsRan: suggestion.ferretsRan,
  }));
  for (const recent of recents ?? []) {
    const path = normalizeProjectPath(recent.path);
    if (putOff(path)) continue;
    const holder = rows.findIndex(row => isAtOrUnder(path, normalizeProjectPath(row.path)));
    if (holder >= 0) {
      const row = rows[holder] as SuggestedRow;
      const later = row.lastActivity === undefined || Date.parse(recent.lastActivity) > Date.parse(row.lastActivity);
      rows[holder] = { ...row, ferretsRan: true, ...(later ? { lastActivity: recent.lastActivity } : {}) };
    } else {
      rows.push({
        path: recent.path,
        name: recent.name === '' ? baseName(recent.path) : recent.name,
        kind: 'recent',
        repoCount: 0,
        repoNames: [],
        ferretsRan: true,
        lastActivity: recent.lastActivity,
      });
    }
  }
  return rows.sort((left, right) => {
    if (left.ferretsRan !== right.ferretsRan) return left.ferretsRan ? -1 : 1;
    const recency = Date.parse(right.lastActivity ?? '') - Date.parse(left.lastActivity ?? '');
    if (Number.isFinite(recency) && recency !== 0) return recency;
    return left.path.localeCompare(right.path);
  });
};

/** `4 repos: a, b, c +1`, `1 repo: x`, `Git repository`, or `Folder ferrets used`: what one row says about what is in it. */
export const suggestionLine = (row: SuggestedRow): string => {
  if (row.kind === 'recent') return 'A folder ferrets used';
  if (row.kind === 'repo') return 'Git repository';
  const shown = row.repoNames.join(', ');
  const more = row.repoCount - row.repoNames.length;
  return `${row.repoCount} ${row.repoCount === 1 ? 'repo' : 'repos'}: ${shown}${more > 0 ? ` +${more}` : ''}`;
};
