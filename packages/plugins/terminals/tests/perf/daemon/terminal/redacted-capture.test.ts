import { describe, expect, it } from 'bun:test';
import type { CellGrid, RedactionScope } from '@ferretry/kernel/contract';
import { redactCapture } from '../../../../daemon/lib/terminal/redacted-capture.ts';
import type { TerminalCapture } from '../../../../daemon/lib/terminal/redraw.ts';

/**
 * CORE-4b: a pane capture (up to 5,000 lines of scrollback, coloured, with wide characters) is read cell by cell, and
 * that reading hands the event loop back by work, so the viewer's stream never holds the main thread for long. The scope
 * has a `cellsAsync` that costs next to nothing (it hands the loop a turn and stars a few cells), so what is measured is
 * the reader's own passes; the vault's own cost is measured in its perf tier (`async-masks.test.ts`).
 */
describe('a pane capture never holds the main thread for long', () => {
  const ESC = '\u001b';

  const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; total: number; ticks: number }> => {
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 1);
    const started = performance.now();
    last = started;
    await work();
    const total = performance.now() - started;
    maxGap = Math.max(maxGap, performance.now() - last);
    clearInterval(timer);
    return { maxGap, total, ticks };
  };

  const captureOf = (rows: number, columns: number, line: (row: number) => string): TerminalCapture => ({
    lines: Array.from({ length: rows }, (_, row) => line(row).slice(0, columns).padEnd(columns, ' ')),
    cols: columns,
    rows,
    cursorX: 0,
    cursorY: 0,
    historySize: rows,
  });

  const scope: RedactionScope = {
    text: text => text,
    cells: grid => grid,
    lines: lines => lines,
    cellsAsync: async (grid: CellGrid): Promise<CellGrid> => {
      await Bun.sleep(0);
      // A few covered runs, so the rewriting of touched rows is measured too.
      const row = (grid.rows[0] ?? []).slice();
      for (let at = 0; at + 12 < row.length; at += 2000) row.fill('*', at, at + 12);
      return { columns: grid.columns, rows: [row] };
    },
  };
  const read = async (capture: TerminalCapture): Promise<TerminalCapture> => await redactCapture(capture, scope);

  for (const [kind, line] of [
    ['public-prefix flood', () => 'sk-ant-api03'.repeat(16)],
    ['coloured plain output', (row: number) => `${ESC}[32mok${ESC}[0m line ${row} of plain output with some words`],
    ['wide characters', (row: number) => `日本語のテキスト ${row} ${'終わり'.repeat(20)}`],
  ] as const)
    it(`a 5,000-line x 192-column capture (${kind}): max gap under 60 ms, and the timer keeps ticking`, async () => {
      const capture = captureOf(5000, 192, line);
      await read({ ...capture, lines: capture.lines.slice(0, 20) }); // warm
      const { maxGap, total, ticks } = await timed(async () => await read(capture));
      console.log(
        `5,000x192 capture, ${kind}: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`,
      );
      expect(ticks).toBeGreaterThan(10);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);
});
