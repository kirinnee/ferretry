import type { MarkdownDiffProps } from '@ferretry/app';
import type { DiffOptions } from 'durian-markdown/diff';
import type { DiffViewOptions } from 'durian-markdown/diff/view';
import { DiffLink } from './md-diff-link.tsx';
import { hypermediaUrlPolicy } from './url-policy.ts';

/**
 * WHAT WE ASK OF DURIAN'S DIFF VIEWER, IN ONE PLACE: nothing about its look. It draws every part it has, with its own marks and its own
 * controls (Rendered or Raw, Unified or Split, White space, a part's steps). What stands here is only what keeps a text of strangers safe, and it
 * is the same for the text of a pull request and for a ferret's change (which may hold what a ferret read in a stranger's page):
 *
 *  - NO ADDRESS IS FETCHED. `urlPolicy` is the chat's door (`url-policy.ts`): no address of a picture, a video, a sound, a PDF or a Lottie file
 *    passes it, at the parse or at the draw, and `loadMedia` refuses whatever would still ask. Such a part says that its file is not shown;
 *  - NO CODE OF AN AUTHOR RUNS. The package runs none for an `interactive` part unless it is asked to (`interactive`), and nobody asks;
 *  - A LINK SAYS WHERE IT GOES: `slots.Link` is our link (`md-diff-link.tsx`); a link that a part draws itself has its address beside it (`md-diff.css`);
 *  - THE WORK IS BOUNDED: the package's UNTRUSTED limits, for both sides. It counts the work of a formula, a layout and a YAML text and stops at
 *    the cap, so one part says that it is too much and the page goes on. Over its limit of blocks it shows its own line diff.
 */

const REFUSED = 'a rendered diff loads nothing: open the file to see it';

/** A `useId` made safe to stand inside an id. */
export const namesOf = (id: string): string => id.replace(/[^\w-]/gu, '');

/**
 * What `diffDocuments` is given. `names` is this view's own (a `useId`): two changed files on one page must share no id, or a link to a heading of
 * the second would jump into the first (the package says it itself: "give each diff on one page its own"). `untrusted` is every cap the package
 * sets for a text nobody reviewed: the one component that may import the package's first entry hands it in (`durian-main-thread.test.ts`).
 */
export const diffOptions = (
  names: string,
  untrusted: Required<NonNullable<NonNullable<DiffOptions['parse']>['limits']>>,
): DiffOptions => ({
  limits: 'untrusted',
  parse: {
    // A file as long as the daemon gives one (1 MiB): the package's own cap is a little under it, and it would show no text at all.
    limits: { ...untrusted, maxInputBytes: 1024 * 1024 },
    urlPolicy: hypermediaUrlPolicy,
    idPrefix: `dh-${names}-`,
  },
});

/** What `renderDiff` is given. No `mode`: the package's own choice, two columns where there is room for them. */
export const viewOptions = (
  { mode, theme }: Pick<MarkdownDiffProps, 'mode'> & { readonly theme: 'light' | 'dark' },
  names: string,
): DiffViewOptions => ({
  ...(mode === undefined ? {} : { mode }),
  theme,
  loadMedia: async () => ({ refused: REFUSED }),
  urlPolicy: hypermediaUrlPolicy,
  slots: { Link: DiffLink },
  history: false,
  idPrefix: `fy-md-diff-${names}-`,
});

/**
 * HOW MUCH TEXT THE VIEWER IS HANDED: always the whole file, with its own line numbers, headings and folds, or none of it. The package caps
 * blocks and lines, not characters. Reading and comparing are quick at any length (two sides of 380,000 characters each: 0.2 s); what
 * costs is the drawing, and the package draws the unchanged blocks of a closed fold too. So the time grows with the file, and a phone that is
 * four times slower than a computer needs about ten seconds at this many characters, the two sides together. Over it the caller's own view
 * stands and the package is not called at all.
 */
export const MAX_DIFF_CHARACTERS = 800_000;

/** Over this many characters, the two sides together, the page says that it compares before it does: the drawing holds it still for seconds. */
export const LONG_DIFF_CHARACTERS = 300_000;

/**
 * One line may not be longer than this in a file over {@link LONG_DIFF_CHARACTERS}. A changed line is drawn whole and in pieces of a few
 * words, so one line costs many times what the same text costs in paragraphs (a changed line of 1 MB held the page for most of a minute).
 */
export const MAX_DIFF_LINE = 100_000;

const sizeOf = (oldText: string | undefined, newText: string | undefined): number =>
  (oldText?.length ?? 0) + (newText?.length ?? 0);

/** Whether the comparing takes long enough to say so first. */
export const isLongDiff = (oldText: string | undefined, newText: string | undefined): boolean =>
  sizeOf(oldText, newText) > LONG_DIFF_CHARACTERS;

const hasLineOver = (text: string, most: number): boolean => {
  for (let from = 0; from + most < text.length; ) {
    const end = text.indexOf('\n', from);
    if (end === -1 || end - from > most) return true;
    from = end + 1;
  }
  return false;
};

/** The sentence's reason when the two sides are too long to draw, or `undefined` when they are not. */
export const overCharacters = (oldText: string | undefined, newText: string | undefined): string | undefined => {
  if (sizeOf(oldText, newText) > MAX_DIFF_CHARACTERS)
    return `more than ${MAX_DIFF_CHARACTERS.toLocaleString('en-US')} characters`;
  if (isLongDiff(oldText, newText) && [oldText, newText].some(text => hasLineOver(text ?? '', MAX_DIFF_LINE)))
    return `a line of more than ${MAX_DIFF_LINE.toLocaleString('en-US')} characters`;
  return undefined;
};
