import type { MarkdownDiffProps } from '@ferretry/app';
import type { DiffOptions } from 'durian-diff/diff';
import type { DiffViewOptions } from 'durian-diff/diff/view';
import { DiffLink } from './md-diff-link.tsx';
import { hypermediaUrlPolicy } from './url-policy.ts';

/**
 * THE ONE PLACE THAT SAYS WHAT A RENDERED DIFF MAY DO. Durian's diff view draws every block with its own renderer, and its
 * defaults are for a page the host trusts: every `https` picture loads (and tells whoever wrote it who looked), every part is
 * LIVE with buttons. A text of a pull request is a stranger's, and a ferret's change may hold what a ferret read in a
 * stranger's page, so BOTH are drawn with the same closed set, built here and nowhere else (a test holds that no option set
 * comes without `components`):
 *
 *  - `components` is empty: a part is drawn as its plain words, so nothing in it runs, asks or presses (the view falls back to
 *    its own, every part, only when `components` is absent: view.tsx);
 *  - `loadMedia` refuses every address, so a video, a picture, a map, a PDF or a gallery asks nothing of the network;
 *  - `urlPolicy` is the chat's door (`url-policy.ts`): no picture at all, only an `http(s)`, `mailto:` or in-page link, and never a
 *    reference envelope or an app route; the same function is given to the PARSE (`diffOptions`) and to the DRAW (`viewOptions`);
 *  - `slots.Link` is our link (`md-diff-link.tsx`), the one that shows where it goes;
 *  - `partStatic` "1": a part that is ever drawn is a still picture of its first step, without controls;
 *  - the limits are the package's UNTRUSTED ones, for both: a file over them is not compared, and the caller shows its own view.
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

/** What `renderDiff` is given. `trust` is read only to say who it is for; the set is the same, never wider for `own`. */
export const viewOptions = (props: Pick<MarkdownDiffProps, 'trust' | 'mode'>, names: string): DiffViewOptions => ({
  mode: props.mode,
  view: 'rendered',
  components: {},
  loadMedia: async () => ({ refused: REFUSED }),
  urlPolicy: hypermediaUrlPolicy,
  slots: { Link: DiffLink },
  partStatic: '1',
  history: false,
  idPrefix: `fy-md-diff-${names}-`,
});
