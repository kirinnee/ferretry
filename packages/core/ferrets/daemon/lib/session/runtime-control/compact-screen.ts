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
 * `Not enough messages to compact.`, `No messages to compact`, `Compaction failed …`, `Compaction canceled.`,
 * `Error during compaction: …`, `Not compacted …`, `Failed to generate conversation summary. Your conversation is
 * unchanged. …`), so an agent that merely writes those words in a reply cannot make a compaction look refused. A
 * refusal still drawn from an EARLIER press is not this press's answer (see `readCompactScreen`). Codex 0.170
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

/**
 * The harness's own refusal lines, matched WHOLE and one row at a time.
 *
 * Two shapes. The EXACT sentences may carry a result marker (`⎿`, a bullet) or an `Error:` lead. The OPEN ones
 * (`Error during compaction: …`, `Not compacted …`, `Failed to generate conversation summary. Your conversation is
 * unchanged. …`) carry a program's own explanation after the opening words, so they may start only at the row's edge,
 * after `⎿` or `Error:` — never after an assistant's bullet, where an agent's prose would be mistaken for the program.
 */
const MARK = String.raw`^[^\S\n]*(?:[⎿⏺●•][^\S\n]*)?(?:Error:[^\S\n]*)?`;
const EDGE = String.raw`^[^\S\n]*(?:⎿[^\S\n]*)?(?:Error:[^\S\n]*)?`;
const NOTHING_TO_COMPACT = new RegExp(
  String.raw`${MARK}(?:Not enough messages to compact|No messages to compact)\.?[^\S\n]*$`,
  'u',
);
const COMPACTION_ENDED = new RegExp(
  String.raw`${MARK}(Compaction (?:failed|canceled|cancelled)\b.{0,160}?)\.?[^\S\n]*$`,
  'u',
);
const COMPACTION_OPEN = new RegExp(
  String.raw`${EDGE}((?:Error during compaction|Not compacted|Failed to generate conversation summary)\b.{0,200}?)[^\S\n]*$`,
  'u',
);

/** The row `❯ /compact` (Claude) or `› /compact` (Codex): the command echoed into the conversation when it was taken. */
const COMPACT_ECHO = /^[^\S\n]*[❯›>][^\S\n]*\/compact[^\S\n]*$/u;

/** The plain sentence for "there was nothing to compact". */
export const NOTHING_TO_COMPACT_REASON = 'There is not enough conversation to compact yet. Nothing was changed.';

/** What a person is told when nobody can prove the outcome. It is the only sentence that never says "failed". */
export const COMPACT_UNSURE = 'Compacting may still be running; look at the ferret before you press again.';

/** What a person is told when a second press meets a compaction that is already running. */
export const COMPACT_ALREADY_RUNNING = 'A compaction is already running; look at the ferret before you press again.';

interface RefusalRow {
  /** The row's place in the window. */
  readonly row: number;
  /** The row as drawn, trimmed: how "the same refusal as before" is told. */
  readonly text: string;
  readonly reason: string;
}

const sentence = (line: string): string => (/[.!?]$/u.test(line) ? line : `${line}.`);

/** Every row of the screen, trailing blank rows dropped. */
const screenRows = (visible: string): readonly string[] => visible.replaceAll('\r\n', '\n').trimEnd().split('\n');

/** Every refusal the program drew in the window, top to bottom. */
function refusalsIn(rows: readonly string[]): readonly RefusalRow[] {
  const found: RefusalRow[] = [];
  for (const [row, line] of rows.entries()) {
    const text = line.trim();
    if (NOTHING_TO_COMPACT.test(line)) {
      found.push({ row, text, reason: NOTHING_TO_COMPACT_REASON });
      continue;
    }
    const ended = COMPACTION_ENDED.exec(line) ?? COMPACTION_OPEN.exec(line);
    if (ended !== null) found.push({ row, text, reason: `The harness says: ${sentence((ended[1] as string).trim())}` });
  }
  return found;
}

/**
 * What the pane shows about the compaction, `visible` being the screen after `/compact` was typed.
 *
 * `before` is the screen from just BEFORE it was typed. A refusal still drawn from an EARLIER press (cancel, then press
 * again) is not the answer to this press, so a refusal counts only when its line is on the WHOLE screen more times than
 * it was before. With no earlier screen to compare, it counts only when it sits below the newest `/compact` echo row (or
 * when no echo row is in view). The running line needs no such care: it is only drawn by a compaction running now.
 *
 * KNOWN LIMIT: when the old line scrolls off the screen in the same moment an identical new one arrives, the two counts
 * match and the answer is `unknown` — never `refused`. For a program that took the text that reads as success, the same
 * as before this reading existed; nothing on one screen can tell those two cases from an unchanged screen.
 */
export function readCompactScreen(visible: string | undefined, before?: string): CompactScreen {
  if (visible === undefined) return { kind: 'unknown' };
  if (paneCompaction(visible) !== undefined) return { kind: 'running' };
  const screen = screenRows(visible);
  // Where a refusal may be: just above the composer. A line far up the screen is an older exchange.
  const near = screen.slice(-REFUSAL_WINDOW_LINES);
  const last = refusalsIn(near).at(-1);
  if (last === undefined) return { kind: 'unknown' };
  const fresh =
    before === undefined
      ? last.row > near.findLastIndex(line => COMPACT_ECHO.test(line))
      : refusalsIn(screen).filter(row => row.text === last.text).length >
        refusalsIn(screenRows(before)).filter(row => row.text === last.text).length;
  return fresh ? { kind: 'refused', reason: last.reason } : { kind: 'unknown' };
}
