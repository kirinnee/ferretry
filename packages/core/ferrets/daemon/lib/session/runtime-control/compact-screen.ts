import { paneCompaction } from '../live/compaction.ts';

/**
 * WHAT THE PANE SAYS ABOUT A `/compact`, read after it was typed.
 *
 * `/compact` is the one runtime control whose OWN effect looks like a turn: Claude Code draws
 * `✢ Compacting conversation… (7s)` and Codex `• Compacting (3s • Esc to interrupt)` for as long as it
 * runs, and the delivery reads any such status line as "a model turn started". That reading is right for a
 * message and wrong for this command: the program took the text and is compacting. So a `/compact` is
 * judged by what the program SHOWS about the compaction, not by the delivery's turn-or-command label.
 *
 * Three answers, and a screen that says none of them is `unknown` — never a failure by itself:
 *
 *   - `running`  — the harness's own compaction status line is up (the grammar every pane reader shares).
 *   - `refused`  — the harness said, in its own words, that it did not compact (too little to compact, the
 *                  compaction failed, or it was canceled). `reason` is a plain sentence for the person.
 *   - `unknown`  — nothing of either: the compaction may have finished already, may not have drawn yet, or
 *                  the screen is one this reading does not know.
 *
 * The refusal lines are matched WHOLE and only on the harness's own wording (Claude Code 2.1.353:
 * `Not enough messages to compact.`, `No messages to compact`, `Compaction failed …`, `Compaction canceled.`),
 * so an agent that merely writes those words in a reply cannot make a compaction look refused. Codex 0.170
 * has no known refusal wording, so for Codex a refusal reads as `unknown` — a declared gap, not a guess.
 *
 * Pure and total: captured text in, a verdict out.
 */
export type CompactScreen =
  | { readonly kind: 'running' }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unknown' };

/** How many rows, counted from the bottom, a refusal may sit in: the line lands just above the composer. */
const REFUSAL_WINDOW_LINES = 14;

/** The line's own marker (`⎿`, a bullet) and an optional `Error:` lead, then the harness's words alone on the line. */
const LEAD = String.raw`^[^\S\n]*(?:[⎿⏺●•][^\S\n]*)?(?:Error:[^\S\n]*)?`;
const TAIL = String.raw`\.?[^\S\n]*$`;
const NOTHING_TO_COMPACT = new RegExp(`${LEAD}(?:Not enough messages to compact|No messages to compact)${TAIL}`, 'mu');
const COMPACTION_ENDED = new RegExp(
  String.raw`${LEAD}(Compaction (?:failed|canceled|cancelled)\b[^\n]{0,160}?)${TAIL}`,
  'mu',
);

/** The plain sentence for "there was nothing to compact". */
export const NOTHING_TO_COMPACT_REASON = 'There is not enough conversation to compact yet. Nothing was changed.';

/** What a person is told when nobody can prove the outcome. It is the only sentence that never says "failed". */
export const COMPACT_UNSURE = 'Compacting may still be running; look at the ferret before you press again.';

/** What a person is told when a second press meets a compaction that is already running. */
export const COMPACT_ALREADY_RUNNING = 'A compaction is already running; look at the ferret before you press again.';

export function readCompactScreen(visible: string | undefined): CompactScreen {
  if (visible === undefined) return { kind: 'unknown' };
  if (paneCompaction(visible) !== undefined) return { kind: 'running' };
  const rows = visible.replaceAll('\r\n', '\n').trimEnd().split('\n').slice(-REFUSAL_WINDOW_LINES).join('\n');
  if (NOTHING_TO_COMPACT.test(rows)) return { kind: 'refused', reason: NOTHING_TO_COMPACT_REASON };
  const ended = COMPACTION_ENDED.exec(rows);
  if (ended !== null) return { kind: 'refused', reason: `The harness says: ${(ended[1] as string).trim()}.` };
  return { kind: 'unknown' };
}
