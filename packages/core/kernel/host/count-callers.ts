/**
 * THROWAWAY, never to land: who asks the disk. Off unless FY_COUNT_CALLERS names an absolute path prefix. While a profile
 * window is open every counted host filesystem call is charged, in memory, to the look, job or timer it was started from
 * (AsyncLocalStorage, so it holds across awaits), and one call in 50 also keeps a short stack. When the last window closes
 * ONE file, `<prefix>-<ms>.json`, is written with node:fs directly: the counter itself makes no counted call.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFileSync } from 'node:fs';

const target = process.env.FY_COUNT_CALLERS;
const SAMPLE = 25;
const NONE = '(no timer: a request, an event or the start)';
const scope = new AsyncLocalStorage<string>();
let open = false;
let openedAt = 0;
let seen = 0;
let passes: Record<string, number> = {};
let calls: Record<string, Record<string, number>> = {};
let stacks: Record<string, number> = {};

const frames = (skip: number, keep: number): string =>
  (new Error().stack ?? '')
    .split('\n')
    .map(line => line.trim().replace(/^at (async )?/u, ''))
    .filter(line => line !== '' && !line.startsWith('Error') && !line.includes('count-callers'))
    .slice(skip, skip + keep)
    .join(' < ');

/** One run of a named look or job: counted as a pass, and everything it asks of the disk is charged to `name`. */
export function counted<T>(name: string, run: () => T): T {
  if (target === undefined) return run();
  if (open) passes[name] = (passes[name] ?? 0) + 1;
  return scope.run(name, run);
}

/** A timer's callback, charged to the place that armed it unless a named look inside it says better. */
export function labelledTimer(fn: () => void): () => void {
  if (target === undefined) return fn;
  const name = `timer: ${frames(1, 3)}`;
  return () => counted(name, fn);
}

export function countCall(operation: string): void {
  if (target === undefined || !open) return;
  const name = scope.getStore() ?? NONE;
  const row = (calls[name] ??= {});
  row[operation] = (row[operation] ?? 0) + 1;
  seen += 1;
  if (seen % SAMPLE !== 0) return;
  const stack = `${name} | ${operation} | ${frames(1, 26)}`;
  stacks[stack] = (stacks[stack] ?? 0) + 1;
}

export function openCount(): void {
  if (target === undefined) return;
  passes = {};
  calls = {};
  stacks = {};
  seen = 0;
  openedAt = Date.now();
  open = true;
}

export function closeCount(): void {
  if (target === undefined || !open) return;
  open = false;
  const total = (row: Record<string, number>): number => Object.values(row).reduce((sum, count) => sum + count, 0);
  const by = Object.entries(calls)
    .map(([name, row]) => {
      const asked = total(row);
      const ran = passes[name];
      return { name, passes: ran ?? null, calls: asked, perPass: ran === undefined ? null : asked / ran, operations: row };
    })
    .sort((a, b) => b.calls - a.calls);
  const report = {
    windowMs: Date.now() - openedAt,
    total: seen,
    by,
    idlePasses: Object.fromEntries(Object.entries(passes).filter(([name]) => calls[name] === undefined)),
    stacks: Object.entries(stacks)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60),
  };
  try {
    writeFileSync(`${target}-${String(Date.now())}.json`, JSON.stringify(report, null, 1), { flag: 'wx', mode: 0o600 });
  } catch {
    // Counting never breaks what it counts.
  }
}

/** Ferrets and Conversation may not import the kernel host: they find `counted` here, and run plainly when it is absent. */
(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('fy.count-callers')] = counted;
