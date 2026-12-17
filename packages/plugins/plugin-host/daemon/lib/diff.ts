import type { FileSet } from './files.ts';
import { countedPaths, utf8Text } from './files.ts';
import { hasInvisible, revealInvisible } from './source-checks.ts';

/**
 * The full diff the owner reads at the yes, and the short stat above it, both made from ONE edit script per file: every
 * counted file that changed, as a unified diff with three lines of context, a new file in full, a removed file named. For a
 * first version (nothing approved) every file is new, so the owner reads every file in full. Text only: a file that is not
 * UTF-8 (an image or a font; the review refuses any other) is named with its size, never dumped.
 *
 * It runs on the daemon's main loop (a scan, and every `GET /review`), so its work is bounded by construction, not by hope:
 * ONE cell budget covers the whole folder (not one per file), lines are compared as integers, and the hunks are made in one
 * pass; and a folder is only ever diffed once its review has accepted it, which caps its lines (`MAX_FOLDER_LINES`), so the
 * linear work is bounded too. A change too big to match line by line inside what is left of the budget is shown as the whole old file removed
 * and the whole new file added, which is still every line the owner has to read. The worst case (a folder at its line cap with a
 * full-budget match) is timed in `tests/unit/diff.test.ts`.
 */

const CONTEXT = 3;
/** The most cells the line matcher fills across the WHOLE folder: 1 M cells is a 4 MiB table and about ten milliseconds. */
const DIFF_BUDGET_CELLS = 1_000_000;

/** A run of lines: unchanged, removed or added. Runs, not lines, so a whole-file rewrite costs no more than its text. */
interface Segment {
  readonly kind: ' ' | '-' | '+';
  readonly lines: string[];
}

/** What is left of the folder's cell budget. */
interface Budget {
  cells: number;
}

const linesOf = (text: string): string[] => {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** Appends a run (a list this call now owns), joining it to the one before when it is the same kind. */
function push(out: Segment[], kind: Segment['kind'], lines: string[]): void {
  if (lines.length === 0) return;
  const last = out[out.length - 1];
  if (last?.kind === kind) for (const line of lines) last.lines.push(line);
  else out.push({ kind, lines });
}

/** Turns the lines of the middle into integers, so the matcher compares numbers and not strings. */
function interned(a: readonly string[], b: readonly string[]): { readonly a: Uint32Array; readonly b: Uint32Array } {
  const ids = new Map<string, number>();
  const id = (line: string): number => {
    let found = ids.get(line);
    if (found === undefined) {
      found = ids.size;
      ids.set(line, found);
    }
    return found;
  };
  return { a: Uint32Array.from(a, id), b: Uint32Array.from(b, id) };
}

/** The runs of an edit script that matches `a` to `b` by longest common subsequence. */
function matched(a: readonly string[], b: readonly string[]): readonly Segment[] {
  const { a: x, b: y } = interned(a, b);
  const width = y.length + 1;
  // table[i * width + j]: the length of the longest common subsequence of a[i..] and b[j..].
  const table = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i -= 1)
    for (let j = y.length - 1; j >= 0; j -= 1)
      table[i * width + j] =
        x[i] === y[j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
  const out: Segment[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      push(out, ' ', [a[i] as string]);
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) {
      push(out, '-', [a[i] as string]);
      i += 1;
    } else {
      push(out, '+', [b[j] as string]);
      j += 1;
    }
  }
  push(out, '-', a.slice(i));
  push(out, '+', b.slice(j));
  return out;
}

/** The edit script between two line lists: shared head and tail first, the middle matched inside the folder's budget. */
function script(before: readonly string[], after: readonly string[], budget: Budget): readonly Segment[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const out: Segment[] = [];
  push(out, ' ', before.slice(0, head));
  const cells = a.length * b.length;
  if (cells === 0 || cells > budget.cells) {
    push(out, '-', a);
    push(out, '+', b);
  } else {
    budget.cells -= cells;
    for (const segment of matched(a, b)) push(out, segment.kind, segment.lines);
  }
  push(out, ' ', before.slice(before.length - tail));
  return out;
}

/** The hunks of an edit script, each with up to {@link CONTEXT} lines either side, made in one pass. */
function hunks(segments: readonly Segment[], reveal: boolean): string[] {
  const out: string[] = [];
  let before = 1;
  let after = 1;
  let open: { start: [number, number]; counts: [number, number]; body: string[] } | undefined;
  const close = (): void => {
    if (open === undefined) return;
    out.push(
      `@@ -${String(open.start[0])},${String(open.counts[0])} +${String(open.start[1])},${String(open.counts[1])} @@`,
    );
    // One by one: a hunk can be a million lines, more than a call can take as arguments.
    for (const line of open.body) out.push(line);
    open = undefined;
  };
  const add = (hunk: NonNullable<typeof open>, kind: Segment['kind'], lines: readonly string[]): void => {
    for (const line of lines) hunk.body.push(reveal ? `${kind}${revealInvisible(line)}` : kind + line);
    if (kind !== '+') hunk.counts[0] += lines.length;
    if (kind !== '-') hunk.counts[1] += lines.length;
  };
  segments.forEach((segment, index) => {
    const n = segment.lines.length;
    if (segment.kind === ' ') {
      if (open !== undefined) {
        // A gap that fits both sides' context joins the two changes in one hunk; a longer one ends this hunk here.
        if (index === segments.length - 1 || n > 2 * CONTEXT) {
          add(open, ' ', segment.lines.slice(0, CONTEXT));
          close();
        } else add(open, ' ', segment.lines);
      }
      before += n;
      after += n;
      return;
    }
    if (open === undefined) {
      const previous = segments[index - 1];
      const lead = previous?.kind === ' ' ? previous.lines.slice(-CONTEXT) : [];
      open = { start: [before - lead.length, after - lead.length], counts: [0, 0], body: [] };
      add(open, ' ', lead);
    }
    add(open, segment.kind, segment.lines);
    if (segment.kind === '-') before += n;
    else after += n;
  });
  close();
  return out;
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/** One changed file's line counts, for the short list above the full diff (`+3 −1`); `binary` files carry none. */
export interface FileStat {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
}

/** What the owner reads: the changed files with their counts, then the unified diff of them. */
export interface FolderDiff {
  readonly stat: readonly FileStat[];
  /** Empty when nothing counted changed. */
  readonly text: string;
}

const count = (segments: readonly Segment[], kind: Segment['kind']): number =>
  segments.reduce((sum, segment) => sum + (segment.kind === kind ? segment.lines.length : 0), 0);

/**
 * The diff of `after` against `before` (`undefined` for a first version), with the stat made from the SAME edit scripts, so
 * the matcher runs once per file and the whole folder shares one budget. Files are taken in path order.
 */
// read-scoped: none — the diff is of the plugin folder's own files, which the owner reads in full before approving them; no ferret text is in it
export function diffFolders(before: FileSet | undefined, after: FileSet): FolderDiff {
  const paths = [...new Set([...(before === undefined ? [] : countedPaths(before)), ...countedPaths(after)])].sort();
  const budget: Budget = { cells: DIFF_BUDGET_CELLS };
  const stat: FileStat[] = [];
  const out: string[] = [];
  for (const path of paths) {
    const was = before?.get(path);
    const now = after.get(path);
    if (was !== undefined && now !== undefined && same(was, now)) continue;
    const shown = revealInvisible(path);
    if (now === undefined) {
      out.push(`--- a/${shown}`, '+++ /dev/null', '(file removed)');
      const wasText = was === undefined ? undefined : utf8Text(was);
      stat.push(
        wasText === undefined
          ? { path: shown, added: 0, removed: 0, binary: true }
          : { path: shown, added: 0, removed: linesOf(wasText).length, binary: false },
      );
      continue;
    }
    const nowText = utf8Text(now);
    const wasText = was === undefined ? '' : utf8Text(was);
    if (nowText === undefined || wasText === undefined) {
      out.push(
        `--- ${was === undefined ? '/dev/null' : `a/${shown}`}`,
        `+++ b/${shown}`,
        `(binary file, ${String(now.length)} bytes${was === undefined ? '' : `, was ${String(was.length)} bytes`})`,
      );
      stat.push({ path: shown, added: 0, removed: 0, binary: true });
      continue;
    }
    const segments = script(linesOf(wasText), linesOf(nowText), budget);
    stat.push({ path: shown, added: count(segments, '+'), removed: count(segments, '-'), binary: false });
    out.push(`--- ${was === undefined ? '/dev/null' : `a/${shown}`}`, `+++ b/${shown}`);
    // One scan of the two texts decides whether any line needs its invisible characters written out.
    for (const line of hunks(segments, hasInvisible(wasText) || hasInvisible(nowText))) out.push(line);
  }
  return { stat, text: out.join('\n') };
}
