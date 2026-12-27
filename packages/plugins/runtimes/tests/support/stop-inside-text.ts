/**
 * THE WATCHER OF "A STOP INSIDE A LONG TEXT": it reads what the agent has written so far (the held output file), and the moment the
 * numbered lines of a count have reached `min` it runs `stop` once. It is one small file, used by the stand-in SIT and by the real
 * try (a bun script that imports it), so the pattern that finds the line is the one that was proved. Pure apart from its two ports.
 */

/** The highest N of a line that starts "N. Capital" in `text` (JSON-escaped or plain), or 0. A digit run before it never counts. */
export function highestLine(text: string): number {
  let highest = 0;
  for (const found of text.matchAll(/(?<![0-9])([1-9][0-9]{0,2})\. [A-Z]/gu))
    highest = Math.max(highest, Number(found[1]));
  return highest;
}

export interface InsideTextOptions {
  /** What the agent wrote so far (the whole held output file). */
  readonly read: () => Promise<string>;
  /** The one act: stop the daemon. Called at most once. */
  readonly stop: () => void | Promise<void>;
  /** Stop at the first poll that sees this many lines (or more). */
  readonly min: number;
  /** A count already past this when seen means the stop came too late: it is NOT done, the result says so. */
  readonly max: number;
  readonly everyMs?: number;
  readonly deadlineMs?: number;
  readonly now?: () => number;
}

export type InsideTextResult =
  | { readonly kind: 'stopped'; readonly line: number; readonly sawAtMs: number; readonly stopCalledAtMs: number }
  | { readonly kind: 'too-late'; readonly line: number }
  | { readonly kind: 'never'; readonly line: number };

export async function stopInsideText(options: InsideTextOptions): Promise<InsideTextResult> {
  const now = options.now ?? Date.now;
  const began = now();
  const every = options.everyMs ?? 20;
  const deadline = options.deadlineMs ?? 120_000;
  let line = 0;
  while (now() - began < deadline) {
    line = highestLine(await options.read());
    if (line > options.max) return { kind: 'too-late', line };
    if (line >= options.min) {
      const sawAtMs = now();
      await options.stop();
      return { kind: 'stopped', line, sawAtMs, stopCalledAtMs: now() };
    }
    await new Promise<void>(resolve => setTimeout(resolve, every));
  }
  return { kind: 'never', line };
}
