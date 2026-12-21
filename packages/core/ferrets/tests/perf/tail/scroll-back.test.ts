/**
 * Scroll back on a log of 20,000 rows: the cost of a page does not grow with how far back it is. Each page is ONE walk down the
 * unique (ferret, epoch, v) index (the plan is pinned in the unit tier), so the rows the store hands back over the whole walk
 * are the rows of the log, once each (not one scan per page), and the time of a page at the far end is the time of the first.
 * The correctness half (0 double, 0 lost, rows arriving, an ended ferret, a host that is down) is the unit tier's, at 2,000.
 */
import { describe, expect, test } from 'bun:test';
import { scrolled } from '../../unit/tail/scroll-walk.ts';

const COUNT = 20_000;
const ARRIVING = 100;

const percentile = (values: readonly number[], share: number): number =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0;

describe(`a walk back through ${COUNT} rows`, () => {
  test('0 double, 0 lost, each row read once, and a page far back costs what the first page cost', async () => {
    const { walk, rig } = await scrolled(COUNT, { arriving: ARRIVING, now: () => performance.now() });
    const found = await walk();
    const sql = rig.db.asked.find(asked => asked.includes('(epoch, v) < (?, ?)')) ?? '';
    const plan = (rig.db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all('oak', 1, 5_000, 50) as { detail: string }[]).map(
      step => step.detail,
    );
    console.log(`scroll-back query plan: ${plan.join(' | ')}`);
    expect(plan.some(step => /SEARCH tail_log USING INDEX sqlite_autoindex_tail_log_1/.test(step))).toBe(true);
    expect(plan.some(step => /SCAN tail_log|TEMP B-TREE/.test(step))).toBe(false);
    expect(found.ended).toBe('start');
    expect(found.ids.length).toBeGreaterThanOrEqual(COUNT);
    expect(found.ids).toEqual(Array.from({ length: found.ids.length }, (_, i) => `r${i + 1}`));
    // Each row once: the page query's rows over the whole walk are the log's rows, plus at most one page's probe of the border.
    expect(found.rowsRead).toBeLessThanOrEqual(found.ids.length + 50);
    const early = found.pageMs.slice(0, 20);
    const late = found.pageMs.slice(-20);
    const median = (values: readonly number[]): number => percentile(values, 0.5);
    console.log(
      `scroll-back ${COUNT} rows: ${found.pages} pages, rows read ${found.rowsRead}, page ms p50 ${median(found.pageMs).toFixed(2)} p99 ${percentile(found.pageMs, 0.99).toFixed(2)} max ${Math.max(...found.pageMs).toFixed(2)}; first 20 pages p50 ${median(early).toFixed(2)}, last 20 pages p50 ${median(late).toFixed(2)}`,
    );
    expect(percentile(found.pageMs, 0.99)).toBeLessThan(100);
    expect(median(late)).toBeLessThan(Math.max(5, median(early) * 5));
  }, 120_000);
});
