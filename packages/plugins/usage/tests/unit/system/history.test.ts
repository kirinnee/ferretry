import { describe, it } from 'bun:test';
import should from 'should';
import { HISTORY_ROWS, SystemViewSchema } from '../../../contract/index.ts';
import { SystemHistory } from '../../../daemon/lib/system/history.ts';

const NOW = Date.UTC(2026, 11, 22, 18);

describe('the last hour in memory', () => {
  it('should keep a row of the readings it was given, with 0 only when 0 was read', () => {
    const ring = new SystemHistory();
    ring.record(
      NOW,
      { loadPerCpu: 0, freeMemoryRatio: 0.25, daemonRssBytes: 1 },
      {
        p99Ms: 1,
        stalls: 0,
        disk: { freeBytes: 25, totalBytes: 100 },
      },
    );
    should(ring.rows()).deepEqual([{ at: new Date(NOW).toISOString(), load: 0, memoryFree: 0.25, diskFree: 0.25 }]);
  });

  it('should say null for a reading that was not there, never 0', () => {
    const ring = new SystemHistory();
    ring.record(NOW, undefined, { p99Ms: 1, stalls: 0, disk: { freeBytes: 5, totalBytes: 0 } });
    should(ring.rows()[0]).containEql({ load: null, memoryFree: null, diskFree: null });
    ring.record(NOW, { loadPerCpu: Number.NaN, freeMemoryRatio: 7, daemonRssBytes: 1 }, undefined);
    should(ring.rows()[1]).containEql({ load: null, memoryFree: null, diskFree: null });
  });

  it('should hold at most 120 rows, newest last, and hand out a copy', () => {
    const ring = new SystemHistory();
    for (let i = 0; i < HISTORY_ROWS + 5; i += 1)
      ring.record(NOW + i * 30_000, { loadPerCpu: i, daemonRssBytes: 1 }, undefined);
    const rows = ring.rows();
    should(rows).have.length(HISTORY_ROWS);
    should(rows[0]?.load).equal(5);
    should(rows.at(-1)?.load).equal(HISTORY_ROWS + 4);
    should(() => SystemViewSchema.shape.history.parse(rows)).not.throw();
    (rows as unknown[]).pop();
    should(ring.rows()).have.length(HISTORY_ROWS);
  });
});
