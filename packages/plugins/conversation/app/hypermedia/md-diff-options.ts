import type { MarkdownDiffProps } from '@ferretry/app';
import type { DiffModel, DiffOptions } from 'durian-markdown/diff';
import type { DiffViewOptions } from 'durian-markdown/diff/view';
import { DiffCode } from './md-diff-code.tsx';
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
 * the second would jump into the first (the package says it itself: "give each diff on one page its own").
 */
export const diffOptions = (names: string): DiffOptions => ({
  limits: 'untrusted',
  parse: { urlPolicy: hypermediaUrlPolicy, idPrefix: `dh-${names}-` },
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
  slots: { Link: DiffLink, Code: DiffCode },
  history: false,
  idPrefix: `fy-md-diff-${names}-`,
});

/**
 * A CHANGED ```mermaid DIAGRAM IS DRAWN IN BOTH VERSIONS. Durian has had no mermaid part since 0.7.0, so to it the fence is code and a change of
 * it is a line diff. Its rows are plain data, and it has one for a part that changed: the old one and the new one, each drawn. A changed diagram is
 * given that row; `DiffCode` draws the two. (Raw still shows the lines.)
 */
export function withDiagramsDrawn(model: DiffModel): DiffModel {
  const diagrams = (side: 'old' | 'new') =>
    new Set(model.blocks[side].filter(block => block.kind === 'code' && block.name === 'mermaid').map(({ id }) => id));
  const [before, after] = [diagrams('old'), diagrams('new')];
  const drawn = new Set<string>();
  const rows = model.rows.map((row): DiffModel['rows'][number] => {
    if (row.op !== 'changed' || row.ws === true || !before.has(row.old) || !after.has(row.new)) return row;
    drawn.add(row.old).add(row.new);
    return { id: row.id, op: 'stacked', old: row.old, new: row.new, sourceLines: row.sourceLines };
  });
  if (drawn.size === 0) return model;
  const asPart = (blocks: DiffModel['blocks']['old']) =>
    blocks.map(block => (drawn.has(block.id) ? { ...block, kind: 'part' as const } : block));
  return { ...model, rows, blocks: { old: asPart(model.blocks.old), new: asPart(model.blocks.new) } };
}

/**
 * HOW MUCH TEXT THE VIEWER MAY BE HANDED. The package caps blocks and lines, not characters, and a file of one long line (or of
 * links in one line) held the whole page still for seconds while it was drawn (measured: 1 MB in one line 9 s, 1 MB of links 19 s).
 * Over this many characters, the two sides together, the caller's own view stands and the package is not called at all.
 * Just under it a file of text and tables is there within a second or two, and the worst found, 150 changed diagrams, in about 15 s.
 */
export const MAX_DIFF_CHARACTERS = 300_000;

/** The sentence's reason when the two sides are too long to draw, or `undefined` when they are not. */
export const overCharacters = (oldText: string | undefined, newText: string | undefined): string | undefined => {
  const size = (oldText?.length ?? 0) + (newText?.length ?? 0);
  return size > MAX_DIFF_CHARACTERS ? `more than ${MAX_DIFF_CHARACTERS.toLocaleString('en-US')} characters` : undefined;
};
