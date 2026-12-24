/**
 * THE CLAUDE `Bash command` DIALOG OF 2.1.353, READ BY THE CARD'S OWN READER (never a second one).
 *
 * 2.1.353 draws: rule / title / description / FENCE / COMMAND / FENCE / reasons / question. Warden's older reader assumed the
 * 2.1.281 layout (a hint and one command line between title and question), so on a 2.1.353 frame it matched nothing: no Yes,
 * no decline, and a question stood for a ferret nobody watched. This file hands such a frame to `readBashDialog` (the one reader
 * the cards use, `core/ferrets/contract/bash-dialog.ts`) over the RAW rows (indents and empty rows kept), and says what came back.
 *
 * THE DESCRIPTION AND THE REASON NEVER COUNT: only `reading.command` leaves this file. What the agent wrote and what Claude says
 * about the question are not compared, not judged and not shown to a model.
 */
import { type BashDialogReading, readBashDialog } from '@ferretry/core-ferrets/contract';

/** How far above its question a dialog's rows are read (the same reach the card's pane reader uses). */
const REACH_ROWS = 60;
const FENCE = /^[╌┄-]{20,}$/u;
const TITLE = /^bash command$/iu;
/** Claude draws "↑ N more lines" under the choices when its box is taller than the pane: part of the dialog is out of sight. */
const MORE_LINES = /^↑\s*\d+\s+more\s+lines?$/iu;

/** The row as it reads without Claude's box gutter and indent. */
const bare = (row: string): string => row.replace(/^\s*[│|]\s?/u, '').trim();

/**
 * What a frame is, as far as this reader can tell:
 *  - `none`: no question row, or no `Bash command` title above it in reach: not a dialog this reader knows.
 *  - `plain`: title and question with no fence between: the 2.1.220 / 2.1.281 layouts, read as they always were.
 *  - `fenced`: a fence between the title and the question (2.1.353): read by the card's reader; `reading.sure` says whether it
 *    is exactly that shape. A frame that is not sure is NEVER a Yes.
 */
export type ClaudeBashFrame =
  | { readonly kind: 'none' }
  | { readonly kind: 'plain' }
  | { readonly kind: 'fenced'; readonly reading: BashDialogReading };

/**
 * `asked` is the question as the record gave it, lower case, countdown folded away, cut at the first `#` or `(`: the same
 * test `locate` makes, so both find the same row.
 */
export function readClaudeBashFrame(visible: string, asked: string, fold: (text: string) => string): ClaudeBashFrame {
  const rows = visible.replaceAll('\r\n', '\n').split('\n');
  const questionAt = rows.findLastIndex(row => asked !== '' && fold(bare(row)).toLowerCase().startsWith(asked));
  if (questionAt < 0) return { kind: 'none' };
  const above = rows.slice(Math.max(0, questionAt - REACH_ROWS), questionAt);
  const titleAt = above.findLastIndex(row => TITLE.test(bare(row)));
  if (titleAt < 0) return { kind: 'none' };
  const fenced = above.slice(titleAt + 1).some(row => FENCE.test(bare(row)));
  if (!fenced) return { kind: 'plain' };
  // Part of the dialog is out of sight: whatever the rows above the question show is not the whole of it.
  if (rows.slice(questionAt + 1).some(row => MORE_LINES.test(bare(row))))
    return { kind: 'fenced', reading: { sure: false, raw: [] } };
  return { kind: 'fenced', reading: readBashDialog(above) };
}
