import type { RedactionScope } from '@ferretry/kernel/contract';

/**
 * The scope's `lines` for text that may be large: a file or a diff is up to a mebibyte, and the synchronous `lines`
 * cannot hand the event loop back (it takes at most 64 KiB of joined text and throws above that), so a scope that
 * has the sliced `linesAsync` is asked through it. A scope without one (a provider with no such optimization) answers
 * `lines` as it always did.
 */
export async function scopeLines(
  scope: RedactionScope,
  lines: readonly string[],
  minimumValueLength?: number,
): Promise<readonly string[]> {
  return scope.linesAsync === undefined
    ? scope.lines(lines, minimumValueLength)
    : await scope.linesAsync(lines, minimumValueLength);
}

/** Milliseconds a pass may hold the main thread before it hands the event loop a turn. */
const SLICE_MS = 8;

/** `await pace()` hands the event loop a turn (a macrotask: `Bun.sleep(0)`, never `setImmediate`) once the pass has held the thread for {@link SLICE_MS}. */
export type Pace = () => Promise<void>;

/**
 * A turn for the event loop NOW. Asked after each call into the scope: the vault's own scan hands the loop a turn only
 * where its work budget runs out, so a whole file scanned inside one budget would otherwise sit right beside the reader's
 * next pass, and the two would hold the thread as one.
 */
export const turn = async (): Promise<void> => {
  await Bun.sleep(0);
};

/** A pacer for one read, by TIME held, so a pass is cut by what it really costs whatever the content. */
export function sliced(): Pace {
  let turn = performance.now();
  return async () => {
    if (performance.now() - turn < SLICE_MS) return;
    await Bun.sleep(0);
    turn = performance.now();
  };
}

/**
 * `line` without its trailing break: `\r\n`, `\n` or `\r`. Slices and compares, never a regular expression: a regex that
 * matches keeps its whole input in `RegExp.input`, and a line here is not masked yet (it may hold a value).
 */
export function withoutBreak(line: string): string {
  if (line.endsWith('\r\n')) return line.slice(0, -2);
  return line.endsWith('\n') || line.endsWith('\r') ? line.slice(0, -1) : line;
}
