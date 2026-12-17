import type { FileSet } from './files.ts';
import { countedPaths } from './files.ts';

/**
 * The full diff the owner reads at the yes: every counted file that changed, as a unified diff with three lines of context,
 * a new file in full, a removed file named. For a first version (nothing approved) every file is new, so the owner reads
 * every file in full. Text only: a file that is not UTF-8 is named with its size, never dumped.
 */

const CONTEXT = 3;
/** The most cells the line matcher fills; a bigger rewrite is shown as one removal and one addition. */
const MAX_CELLS = 4_000_000;
const decoder = new TextDecoder('utf-8', { fatal: true });

function textOf(bytes: Uint8Array): string | undefined {
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

const linesOf = (text: string): string[] => {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

type Op = { readonly kind: ' ' | '-' | '+'; readonly line: string };

/** The edit script between two line lists: shared head and tail first, the middle by longest common subsequence. */
function script(before: readonly string[], after: readonly string[]): readonly Op[] {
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
  const ops: Op[] = before.slice(0, head).map(line => ({ kind: ' ', line }));
  if (a.length * b.length > MAX_CELLS) {
    ops.push(...a.map((line): Op => ({ kind: '-', line })), ...b.map((line): Op => ({ kind: '+', line })));
  } else {
    // table[i][j]: the length of the longest common subsequence of a[i..] and b[j..].
    const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1)
      for (let j = b.length - 1; j >= 0; j -= 1)
        (table[i] as Uint32Array)[j] =
          a[i] === b[j]
            ? ((table[i + 1] as Uint32Array)[j + 1] as number) + 1
            : Math.max((table[i + 1] as Uint32Array)[j] as number, (table[i] as Uint32Array)[j + 1] as number);
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ kind: ' ', line: a[i] as string });
        i += 1;
        j += 1;
      } else if (((table[i + 1] as Uint32Array)[j] as number) >= ((table[i] as Uint32Array)[j + 1] as number)) {
        ops.push({ kind: '-', line: a[i] as string });
        i += 1;
      } else {
        ops.push({ kind: '+', line: b[j] as string });
        j += 1;
      }
    }
    for (; i < a.length; i += 1) ops.push({ kind: '-', line: a[i] as string });
    for (; j < b.length; j += 1) ops.push({ kind: '+', line: b[j] as string });
  }
  ops.push(...before.slice(before.length - tail).map((line): Op => ({ kind: ' ', line })));
  return ops;
}

/** The hunks of an edit script, each with up to {@link CONTEXT} lines either side. */
function hunks(ops: readonly Op[]): string[] {
  const changed = ops.flatMap((op, index) => (op.kind === ' ' ? [] : [index]));
  const out: string[] = [];
  let k = 0;
  while (k < changed.length) {
    let from = Math.max(0, (changed[k] as number) - CONTEXT);
    let to = Math.min(ops.length, (changed[k] as number) + CONTEXT + 1);
    k += 1;
    while (k < changed.length && (changed[k] as number) - CONTEXT <= to) {
      to = Math.min(ops.length, (changed[k] as number) + CONTEXT + 1);
      k += 1;
    }
    from = Math.max(0, from);
    const slice = ops.slice(from, to);
    const beforeStart = ops.slice(0, from).filter(op => op.kind !== '+').length + 1;
    const afterStart = ops.slice(0, from).filter(op => op.kind !== '-').length + 1;
    const beforeCount = slice.filter(op => op.kind !== '+').length;
    const afterCount = slice.filter(op => op.kind !== '-').length;
    out.push(`@@ -${String(beforeStart)},${String(beforeCount)} +${String(afterStart)},${String(afterCount)} @@`);
    out.push(...slice.map(op => `${op.kind}${op.line}`));
  }
  return out;
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/** The unified diff of `after` against `before` (`undefined` for a first version); empty when nothing counted changed. */
export function renderChanges(before: FileSet | undefined, after: FileSet): string {
  const paths = [...new Set([...(before === undefined ? [] : countedPaths(before)), ...countedPaths(after)])].sort();
  const out: string[] = [];
  for (const path of paths) {
    const was = before?.get(path);
    const now = after.get(path);
    if (was !== undefined && now !== undefined && same(was, now)) continue;
    if (now === undefined) {
      out.push(`--- a/${path}`, '+++ /dev/null', '(file removed)');
      continue;
    }
    const nowText = textOf(now);
    const wasText = was === undefined ? '' : textOf(was);
    if (nowText === undefined || wasText === undefined) {
      out.push(
        `--- ${was === undefined ? '/dev/null' : `a/${path}`}`,
        `+++ b/${path}`,
        `(binary file, ${String(now.length)} bytes${was === undefined ? '' : `, was ${String(was.length)} bytes`})`,
      );
      continue;
    }
    out.push(
      `--- ${was === undefined ? '/dev/null' : `a/${path}`}`,
      `+++ b/${path}`,
      ...hunks(script(linesOf(wasText), linesOf(nowText))),
    );
  }
  return out.join('\n');
}

/** One changed file's line counts, for the short list above the full diff (`+3 −1`); `binary` files carry none. */
export interface FileStat {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
}

/** Each counted file that changed, with how many lines were added and removed: the overview the owner reads before the diff. */
export function changeStat(before: FileSet | undefined, after: FileSet): readonly FileStat[] {
  const paths = [...new Set([...(before === undefined ? [] : countedPaths(before)), ...countedPaths(after)])].sort();
  const out: FileStat[] = [];
  for (const path of paths) {
    const was = before?.get(path);
    const now = after.get(path);
    if (was !== undefined && now !== undefined && same(was, now)) continue;
    const wasText = was === undefined ? '' : textOf(was);
    const nowText = now === undefined ? '' : textOf(now);
    if (wasText === undefined || nowText === undefined) {
      out.push({ path, added: 0, removed: 0, binary: true });
      continue;
    }
    const ops = script(linesOf(wasText), linesOf(nowText));
    out.push({
      path,
      added: ops.filter(op => op.kind === '+').length,
      removed: ops.filter(op => op.kind === '-').length,
      binary: false,
    });
  }
  return out;
}
