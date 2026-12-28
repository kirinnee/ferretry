/** Finding on a pull request's or an issue's page what a link to it named: one comment, or lines of a changed file. */
import type { ThingPlace } from '../../lib/thing.ts';

/** The attribute an entry carries: the name GitHub gives the comment in its address (`issuecomment-12`). */
export const COMMENT_AT = 'data-gh-at';

/** That name, read from the comment's own address; `undefined` when it has none. */
export function commentName(url: string): string | undefined {
  try {
    const { hash } = new URL(url);
    return hash === '' ? undefined : hash.slice(1);
  } catch {
    return undefined;
  }
}

/** The elements of a place, in reading order; none while it is not on the page. */
export function findPlace(root: HTMLElement, at: ThingPlace): readonly HTMLElement[] {
  if ('comment' in at)
    return [...root.querySelectorAll<HTMLElement>(`[${COMMENT_AT}]`)]
      .filter(each => each.getAttribute(COMMENT_AT) === at.comment)
      .slice(0, 1);
  const { path, line } = at;
  /** The sentence that stands where the place would be, once it is known not to be in this change. */
  const gone = (): readonly HTMLElement[] =>
    [...root.querySelectorAll<HTMLElement>('[data-diff-gone]')].filter(each => each.dataset.diffGone === path);
  if (line === undefined) {
    const file = [...root.querySelectorAll<HTMLElement>('[data-diff-file]')].filter(
      each => each.dataset.diffFile === path,
    );
    return file.length > 0 ? file : gone();
  }
  const side = at.side ?? 'right';
  const last = Math.max(line, at.endLine ?? line);
  const rows = new Map<number, HTMLElement>();
  for (const row of root.querySelectorAll<HTMLElement>('[data-diff-number]')) {
    if (row.dataset.diffPath !== path) continue;
    // One column draws an unchanged line once, under its new number: on the old side it is found by its old one.
    const own = row.dataset.diffSide === side;
    const number = Number(own ? row.dataset.diffNumber : side === 'left' ? row.dataset.diffWas : undefined);
    if (number >= line && number <= last && (own || !rows.has(number))) rows.set(number, row);
  }
  return rows.size > 0 ? [...rows.values()] : gone();
}

/** Names a place and the asking for it (`useGoTo`'s key). */
export const placeKey = (at: ThingPlace | undefined, asked: number): string =>
  at === undefined ? '' : JSON.stringify([asked, at]);
