import { NOT_NEEDED } from '../v2/item-page.ts';
import { paragraphs } from '../v2/item-words.ts';

/** The words a test names of an item, each by what it says. A missing one is not said. */
interface Named {
  /** The line "You wanted" over the tabs. */
  readonly about?: string | null | undefined;
  /** What this is, for somebody who knows nothing of it: first in `now`. */
  readonly context?: string | null | undefined;
  /** How it stands: after it. */
  readonly where?: string | null | undefined;
  /** What the owner does: the last paragraph of `now`. */
  readonly need?: string | null | undefined;
}

/**
 * AN ITEM FILE from the words a test names: `about` is the line over the tabs, and `context`, `where` and `need` are the paragraphs of `now`, in that order.
 * Over an item file that is spread in, a named word takes the place of the one that stood there.
 */
export function itemFile<Rest extends Record<string, unknown>>({
  about,
  context,
  where,
  need,
  ...rest
}: Rest & Named): Omit<Rest, keyof Named> & { readonly overview: unknown; readonly now: string } {
  const held = typeof rest.now === 'string' ? paragraphs(rest.now) : [];
  const told = where ?? held.slice(0, -1).join('\n\n');
  const now = [context, told, need ?? held.at(-1)]
    .filter(part => part !== undefined && part !== null && part !== '' && part !== NOT_NEEDED)
    .join('\n\n');
  return {
    ...rest,
    overview:
      about === undefined
        ? (rest.overview ?? [{ label: 'You wanted', text: 'What it is for' }])
        : [{ label: 'You wanted', text: about }],
    now,
  } as never;
}
