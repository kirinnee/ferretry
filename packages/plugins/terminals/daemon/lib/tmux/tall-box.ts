/**
 * A Claude composer too tall for its pane.
 *
 * When a draft runs past the rows Claude's box may take, the box draws only the LAST rows of it and folds the rest into
 * its top rule: `─── ↑ 1 more ───`. There is no prompt row on screen then (it is one of the rows folded away), so the
 * ordinary composer reading finds none, and the first characters of the payload — all the landing proof ever counted —
 * are hidden. A message of about eight rows or more at 80 columns was typed and never sent for that reason.
 *
 * What such a box DOES show is the end of the draft. It is proof of a payload only when
 *  - what stands between the box's two rules is the end of exactly this payload, whole, with nothing after it,
 *  - that tail is long enough to be nobody else's,
 *  - the rows hidden above plus the rows shown are exactly the rows THIS payload takes at the box's width, and each shown
 *    row is the row ours takes there: words typed in FRONT of ours move the breaks, so in one long paragraph they usually
 *    fail this, and only two or three letters ("hi ", "ok ") can still pass. In a message of SEVERAL lines any words in
 *    front pass while the first line has room and is folded away, since later lines do not move. Both need a person to type
 *    in the moment between our last look at the empty box and our first key; no screen shows that, the words are sent and
 *    not lost, and without this reading a tall message is never sent. And
 *  - the box is not scrolled up (`↓ N more` under it): then it shows the middle of the draft, not its end.
 */

/** The top rule of a folded box, naming how many rows are hidden above the visible part. */
const TALL_BOX_TOP = /^[─━]{3,}\s*↑\s*(\d+)\s+more\s*[─━]*\s*$/u;
/** Any flush rule: it closes the box. */
const RULE = /^[─━]{3,}/u;
/** A closing rule that names rows hidden BELOW: the person moved the cursor up. */
const BELOW = /↓\s*\d+\s+more/u;

/** The fewest characters of a visible tail that can belong to nobody else. */
const TALL_TAIL_MIN_CHARS = 50;

/** Columns Claude keeps free around its text: the two of the `❯ ` / indent column and two of margin. */
const TEXT_MARGIN = 4;

export interface TallBox {
  /** The rows the box still shows, one per line, trimmed. */
  readonly text: string;
  /** How many rows the box shows. */
  readonly shownRows: number;
  /** How many rows are folded into the top rule. */
  readonly hiddenRows: number;
  /** Rows are also hidden BELOW: the box is scrolled and does not show the end of the draft. */
  readonly scrolledUp: boolean;
  /** The width of the rule: the pane's columns. */
  readonly columns: number;
}

/** The folded box at the bottom of the frame, or `undefined` when there is none (or it has no closing rule or no rows). */
export function readTallBox(visible: string): TallBox | undefined {
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const top = TALL_BOX_TOP.exec(lines[index] as string);
    if (top === null) continue;
    const rows: string[] = [];
    for (let row = index + 1; row < lines.length; row += 1) {
      const line = lines[row] as string;
      if (RULE.test(line)) {
        // Only the LAST box counts: another flush rule below this closing one means the folded rule was higher up, with
        // an ordinary box under it (a line of the conversation that looks like a fold must not make that ferret "occupied").
        if (rows.length === 0 || lines.slice(row + 1).some(below => RULE.test(below))) return undefined;
        return {
          text: rows.map(shown => shown.trim()).join('\n'),
          shownRows: rows.length,
          hiddenRows: Number(top[1]),
          scrolledUp: BELOW.test(line),
          columns: Math.max((lines[index] as string).length, line.length),
        };
      }
      rows.push(line);
    }
    return undefined;
  }
  return undefined;
}

/**
 * The rows `text` takes at `columns`, one string each: every line wrapped greedily at word breaks, a word longer than a
 * row cut, the spaces in front of a line counted into its first row's width, and a row filled exactly to the edge passing
 * its trailing space to the row after it.
 */
export function rowsOf(text: string, columns: number): readonly string[] {
  const width = Math.max(1, columns - TEXT_MARGIN);
  const rows: string[] = [];
  for (const line of text.replaceAll('\r\n', '\n').split('\n')) {
    let row = ' '.repeat(Math.min(width - 1, /^ */u.exec(line)?.[0].length ?? 0));
    for (const word of line.split(/\s+/u).filter(part => part.length > 0)) {
      const glue = row.trim() === '' ? '' : ' ';
      if ([...row].length + glue.length + [...word].length <= width) {
        row += glue + word;
        continue;
      }
      // A row filled EXACTLY to the edge leaves the space after its last word to the next row, which then holds one letter less
      // (measured on a real Claude Code 2.1.353: 46 letters at 50 columns, then the next row holds 45).
      const carriesSpace = row.trim() !== '' && [...row].length === width;
      if (row.trim() !== '') rows.push(row);
      let rest = [...(carriesSpace ? ` ${word}` : word)];
      while (rest.length > width) {
        rows.push(rest.slice(0, width).join(''));
        rest = rest.slice(width);
      }
      row = rest.join('');
    }
    rows.push(row);
  }
  return rows;
}

const squeeze = (value: string): string => value.normalize('NFC').replaceAll('```', '').replace(/\s+/gu, '');

/**
 * Whether the frame's folded box shows exactly the END of `text`: whitespace aside, what it shows is a tail of the
 * payload, at least {@link TALL_TAIL_MIN_CHARS} characters long, shorter than the whole payload (the rest is the hidden
 * part), the box is not scrolled up, and hidden plus shown rows are the rows this payload takes at the box's width.
 */
export function tallTailEndsPayload(visible: string, text: string): boolean {
  const box = readTallBox(visible);
  if (box === undefined || box.scrolledUp) return false;
  const shown = squeeze(box.text);
  const wanted = squeeze(text);
  if (shown.length < TALL_TAIL_MIN_CHARS || wanted.length <= shown.length || !wanted.endsWith(shown)) return false;
  // The rows themselves, not only their number: a few words typed in FRONT of ours usually leave the count as it was (the
  // last row has room) and move every break, so each shown row must be the row ours takes at that place. Two or three
  // letters ("hi ", "ok ") that move no break can still pass, and in a message of several lines any words in front of a first
  // line that is folded away; no screen can tell them apart from our own typing, so this stays a declared limit.
  const ours = rowsOf(text, box.columns);
  if (box.hiddenRows + box.shownRows !== ours.length) return false;
  const tail = ours.slice(box.hiddenRows);
  return box.text.split('\n').every((row, at) => squeeze(row) === squeeze(tail[at] ?? ''));
}
