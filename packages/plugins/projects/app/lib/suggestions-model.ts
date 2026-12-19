import type { SuggestionsAnswer, SuggestionTier } from '../../contract/index.ts';
import { normalizeProjectPath } from './folders.ts';

/** One line of the one "Suggested" list: a folder the daemon found, or one a ferret used that the scan did not reach. */
export interface SuggestedRow {
  readonly path: string;
  readonly name: string;
  /** A repository, a plain folder holding repositories, or a folder ferrets used that nothing else said anything about. */
  readonly kind: 'repo' | 'folder' | 'recent';
  /** A git repository with a remote, one without, or a plain folder: the list is ranked by it. */
  readonly tier: SuggestionTier;
  /** Where the repository's remote points, as `host/owner/name`. */
  readonly remote?: string;
  /** How many repositories it holds; 0 for a `recent` folder (nobody looked inside). */
  readonly repoCount: number;
  readonly repoNames: readonly string[];
  readonly ferretsRan: boolean;
  /** When a ferret last used it, when the ferret list said. */
  readonly lastActivity?: string;
}

const TIER_ORDER: readonly SuggestionTier[] = ['remote', 'git', 'plain'];

const isAtOrUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * The one "Suggested" list, as the daemon answers it: what a scan of the home found and the folders ferrets used, already judged
 * by the daemon's one predicate (no temp or scratchpad folder, no linked checkout of a project, nothing gone). Nothing is added
 * here from the ferret list: a second source in the app is how a scratch folder got above a real repository. A folder put off
 * ("Not now") is hidden: that folder, and the checkouts a put-off suggestion folded (the answer's `folded`), and what is inside
 * those; a folder that only sits above others hides none of them. `dismissedHere` is every folder this page said "Not now" to and
 * the daemon took, kept for the page's life, so a folder the daemon no longer lists still stays gone.
 *
 * Ranked: git repositories with a remote, then git repositories without one, then plain folders; inside a tier, folders ferrets
 * ran in first, then the newest use, then the path.
 *
 * `null` when the answer was not read, which is "not known", never "nothing to suggest".
 */
export const suggestedRows = (
  answer: SuggestionsAnswer | null,
  dismissedHere: readonly string[] = [],
): readonly SuggestedRow[] | null => {
  if (answer === null) return null;
  const exact = new Set([...answer.dismissed, ...dismissedHere].map(normalizeProjectPath));
  const folded = answer.folded.map(normalizeProjectPath);
  const putOff = (path: string): boolean => exact.has(path) || folded.some(checkout => isAtOrUnder(path, checkout));
  return answer.suggestions
    .filter(suggestion => !putOff(normalizeProjectPath(suggestion.path)))
    .map(suggestion => ({
      path: suggestion.path,
      name: suggestion.name,
      kind: suggestion.kind,
      tier: suggestion.tier,
      ...(suggestion.remote === undefined ? {} : { remote: suggestion.remote }),
      repoCount: suggestion.repoCount,
      repoNames: suggestion.repoNames,
      ferretsRan: suggestion.ferretsRan,
      ...(suggestion.lastActivity === undefined ? {} : { lastActivity: suggestion.lastActivity }),
    }))
    .sort((left, right) => {
      if (left.tier !== right.tier) return TIER_ORDER.indexOf(left.tier) - TIER_ORDER.indexOf(right.tier);
      if (left.ferretsRan !== right.ferretsRan) return left.ferretsRan ? -1 : 1;
      const recency = Date.parse(right.lastActivity ?? '') - Date.parse(left.lastActivity ?? '');
      if (Number.isFinite(recency) && recency !== 0) return recency;
      return left.path.localeCompare(right.path);
    });
};

/**
 * What one row says about what is in it: `Git repo · github.com/o/r`, `Git repo` (no remote), `4 repos: a, b, c +1`, or
 * `Plain folder` for a folder ferrets used.
 */
export const suggestionLine = (row: SuggestedRow): string => {
  if (row.kind === 'recent') return 'Plain folder';
  if (row.kind === 'repo') return row.remote === undefined ? 'Git repo' : `Git repo · ${row.remote}`;
  const shown = row.repoNames.join(', ');
  const more = row.repoCount - row.repoNames.length;
  return `${row.repoCount} ${row.repoCount === 1 ? 'repo' : 'repos'}: ${shown}${more > 0 ? ` +${more}` : ''}`;
};
