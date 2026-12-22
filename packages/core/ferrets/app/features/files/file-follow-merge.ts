/**
 * A FERRET CHANGED THE FILE WHILE A PERSON HAS UNSAVED TEXT IN IT: the three-way, with no editor in it.
 *
 *   base   what the file was when the person opened it (or last saved)
 *   mine   what the person has now
 *   theirs what the disk has now
 *
 * `base -> theirs` is turned into changes (the diff of `@codemirror/merge`), `base -> mine` too, and when the two sets touch
 * DIFFERENT lines (never the same line, never two lines next to each other) theirs are mapped over mine (`ChangeSet.map`) and
 * applied to mine. Anything else answers `overlap` and nothing is guessed: no text is kept twice and none is dropped.
 *
 * The diff runs over LINES (each distinct line is one symbol of a short string), not over characters. A character diff slides
 * a deleted block by whatever its first characters share with what follows ("line 8" deleted before "line 11" may be spelled
 * as the deletion of `ine 8…\nl`), which would make a change on a far line look like it touches its neighbour; and it is far
 * cheaper on a long file. A line that changed is replaced whole for the decision (and an insertion or deletion among equal lines is
 * taken to sit anywhere among them); the splices handed to the editor are cut down to the characters that differ.
 *
 * Text arrives and leaves as the file's own bytes decoded (CRLF kept, a BOM a plain first character, a missing final newline
 * missing); the work is done on LF text, which is what the editor holds, and the splices are in that editor's coordinates.
 * A file whose line endings are not the same in all three (or are mixed) is `overlap`: lines cannot be told apart safely.
 *
 * This module is loaded on demand (it carries the diff): `file-drafts.ts` imports it with `import()`.
 */
import { diff } from '@codemirror/merge';
import { ChangeSet, Text } from '@codemirror/state';
import { lineEndings } from './file-edit-model.ts';

/** One edit to the person's text, in the editor's own coordinates (LF lines), all against the same starting text. */
export interface Splice {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** Whole lines of the merged text (1-based, inclusive) that the disk's change touched: what the editor marks for a few seconds. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

export type FollowMerge =
  | {
      readonly kind: 'merged';
      /** The merged text as the file's own bytes decode (CRLF restored). */
      readonly text: string;
      /** What to dispatch to an editor holding `mine` (LF lines) to make it the merged text. Empty when nothing changed. */
      readonly splices: readonly Splice[];
      readonly lines: readonly LineRange[];
    }
  | { readonly kind: 'overlap' };

/** The time the diff may take before it falls back to a coarser (still valid) one: a coarse diff only makes `overlap` likelier. */
const DIFF_TIMEOUT_MS = 1000;

/**
 * What the character cut may spend, for the WHOLE merge. The editor only needs small splices where a line changed a little, so
 * the cut looks at a block only when what is left of it (both sides, after the start and end they share are taken off) is this
 * many characters or fewer, and stops looking once the merge has spent this long. A bigger block is replaced whole: the editor
 * gets one larger splice, and the page is never held by a diff of text that was rewritten anyway.
 */
const CUT_MAX_CHARS = 2000;
const CUT_BUDGET_MS = 100;
const CUT_CALL_MS = 50;

/** The character diff the cut uses (a test hands its own to see how much text reaches it). */
type CharDiff = typeof diff;

interface Cut {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
}

/** One merge's cut: the edits that turn `a` into `b`, as small as the budget allows. */
const cutter = (charDiff: CharDiff): ((a: string, b: string) => readonly Cut[]) => {
  let spent = 0;
  return (a, b) => {
    // The start and end both share come off first (cheap, and most of a typed-over line is that). They never split a character pair.
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    if (start > 0 && /[\ud800-\udbff]/u.test(a[start - 1] as string)) start -= 1;
    let end = 0;
    while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
      end += 1;
    if (end > 0 && /[\udc00-\udfff]/u.test(a[a.length - end] as string)) end -= 1;
    const whole = [{ fromA: start, toA: a.length - end, fromB: start, toB: b.length - end }];
    const [left, right] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
    if (left.length + right.length > CUT_MAX_CHARS || spent > CUT_BUDGET_MS) return whole;
    const began = performance.now();
    const parts = charDiff(left, right, { timeout: CUT_CALL_MS });
    spent += performance.now() - began;
    return parts.map(part => ({
      fromA: part.fromA + start,
      toA: part.toA + start,
      fromB: part.fromB + start,
      toB: part.toB + start,
    }));
  };
};

/** The most distinct lines three texts may hold for the diff to give each its own symbol (one UTF-16 unit, below the surrogates). */
const MAX_DISTINCT_LINES = 0xd7ff;

/** Lines `i..j` of the base replaced by `lines` of the other text: `i === j` is an insertion between two lines. */
interface LineEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** Closed interval of line boundaries an edit sits on: lines `a..b` replaced are `[a - 1, b]`, lines added between two are one point. */
interface Interval {
  readonly from: number;
  readonly to: number;
}

/** The lines of a text, each with the break that ends it (the last line has none, and a text ending in a break has no last line). */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];

const offsets = (lines: readonly string[]): number[] => {
  const at = [0];
  for (const line of lines) at.push((at.at(-1) as number) + line.length);
  return at;
};

/** Edits turning `base` lines into `other` lines, as character edits of the base text and as intervals of line boundaries. */
const editsBetween = (
  base: readonly string[],
  other: readonly string[],
  symbols: ReadonlyMap<string, string>,
  baseAt: readonly number[],
): { readonly edits: LineEdit[]; readonly intervals: Interval[] } => {
  const spell = (lines: readonly string[]): string => lines.map(line => symbols.get(line) as string).join('');
  const edits: LineEdit[] = [];
  const intervals: Interval[] = [];
  for (const change of diff(spell(base), spell(other), { timeout: DIFF_TIMEOUT_MS })) {
    // The diff can answer an empty change (nothing taken out, nothing put in): it is no change, and must not count as touching.
    if (change.fromA === change.toA && change.fromB === change.toB) continue;
    edits.push({
      from: baseAt[change.fromA] as number,
      to: baseAt[change.toA] as number,
      insert: other.slice(change.fromB, change.toB).join(''),
    });
    intervals.push(slide(base, other, change));
  }
  return { edits, intervals };
};

/**
 * How far a pure insertion or deletion of lines could sit and still make the same text. Over equal lines a diff cannot say which
 * of them was meant ("delete row 1 of three equal rows" is also "delete row 3"), so the edit is taken to cover every place it could
 * be: it is widened over the equal lines on both sides. A replacement names its lines and is left as it is. Asking once too often
 * is better than a merge that picked the wrong equal line.
 */
const slide = (
  base: readonly string[],
  other: readonly string[],
  {
    fromA,
    toA,
    fromB,
    toB,
  }: { readonly fromA: number; readonly toA: number; readonly fromB: number; readonly toB: number },
): Interval => {
  const deleting = toA > fromA;
  if (deleting && toB > fromB) return { from: fromA, to: toA };
  // The lines that move: the ones taken out of the base, or the ones put in; `side` holds them and what lies around them.
  const side = deleting ? base : other;
  const [start, end] = deleting ? [fromA, toA] : [fromB, toB];
  let [a, b, to] = [start, end, toA];
  while (b < side.length && side[a] === side[b]) {
    a += 1;
    b += 1;
    to += 1;
  }
  [a, b] = [start, end];
  let from = fromA;
  while (a > 0 && side[a - 1] === side[b - 1]) {
    a -= 1;
    b -= 1;
    from -= 1;
  }
  return { from, to };
};

/** Whether any interval of one list meets one of the other (each list sorted and without overlaps inside itself). */
const touching = (a: readonly Interval[], b: readonly Interval[]): boolean => {
  let x = 0;
  let y = 0;
  while (x < a.length && y < b.length) {
    const left = a[x] as Interval;
    const right = b[y] as Interval;
    if (left.from <= right.to && right.from <= left.to) return true;
    // Advance whichever ends first: the other may still meet the next one.
    if (left.to < right.to) x += 1;
    else y += 1;
  }
  return false;
};

const toLf = (text: string, crlf: boolean): string => (crlf ? text.replaceAll('\r\n', '\n') : text);

const joined = (doc: Text, crlf: boolean): string => doc.sliceString(0, undefined, crlf ? '\r\n' : '\n');

/** Merges what the disk changed (`base -> theirs`) into what the person typed (`base -> mine`), or says they meet. */
export const mergeDiskChange = (base: string, mine: string, theirs: string, charDiff: CharDiff = diff): FollowMerge => {
  const style = lineEndings(base);
  if (style === 'mixed' || lineEndings(mine) !== style || lineEndings(theirs) !== style) return { kind: 'overlap' };
  // The person already has what the disk has: the file simply is the person's text now.
  if (mine === theirs) return { kind: 'merged', text: mine, splices: [], lines: [] };
  const crlf = style === 'crlf';
  const [b, m, t] = [toLf(base, crlf), toLf(mine, crlf), toLf(theirs, crlf)];
  const [baseLines, mineLines, theirLines] = [linesOf(b), linesOf(m), linesOf(t)];
  const symbols = new Map<string, string>();
  for (const line of [...baseLines, ...mineLines, ...theirLines])
    if (!symbols.has(line)) symbols.set(line, String.fromCharCode(symbols.size + 1));
  if (symbols.size > MAX_DISTINCT_LINES) return { kind: 'overlap' };

  const baseAt = offsets(baseLines);
  const theirs$ = editsBetween(baseLines, theirLines, symbols, baseAt);
  const mine$ = editsBetween(baseLines, mineLines, symbols, baseAt);
  if (touching(theirs$.intervals, mine$.intervals)) return { kind: 'overlap' };

  const theirSet = ChangeSet.of(theirs$.edits, b.length);
  const mySet = ChangeSet.of(mine$.edits, b.length);
  // Theirs, as edits of the person's text. Neither side touches the other's lines, so no two insert at one point and the order
  // of the two sets does not matter.
  const mapped = theirSet.map(mySet);
  const merged = mapped.apply(Text.of(m.split('\n')));
  const splices: Splice[] = [];
  const lines: LineRange[] = [];
  const cut = cutter(charDiff);
  mapped.iterChanges((fromA, toA, fromB, toB, inserted) => {
    // A changed line is replaced whole for the DECISION, but cut down to the characters that differ for the EDITOR: the person's undo
    // then puts back only their own characters beside the disk's, never into the next line.
    const now = inserted.toString();
    for (const part of cut(m.slice(fromA, toA), now))
      if (part.toA > part.fromA || part.toB > part.fromB)
        splices.push({ from: fromA + part.fromA, to: fromA + part.toA, insert: now.slice(part.fromB, part.toB) });
    // The lines the disk's text now occupies in the merged text (a pure deletion marks the line the gap closed on). The break
    // ending the last line is that line's own, so a position just after it is not on the next line.
    const end = toB > fromB && inserted.sliceString(inserted.length - 1) === '\n' ? toB - 1 : toB;
    const range = { from: merged.lineAt(fromB).number, to: merged.lineAt(end).number };
    const last = lines.at(-1);
    if (last !== undefined && range.from <= last.to)
      lines[lines.length - 1] = { from: last.from, to: Math.max(last.to, range.to) };
    else lines.push(range);
  });
  return { kind: 'merged', text: joined(merged, crlf), splices, lines };
};
