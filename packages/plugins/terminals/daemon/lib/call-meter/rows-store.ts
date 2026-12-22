/**
 * The meter's rows on disk (docs/call-meter.md): numbers only, one table. Kept 30 days and at most 2,000,000 rows,
 * oldest first, in steps of 5,000 so no step holds the database for long; a removed ferret's rows go the same way.
 */
import type { SqliteHandle } from '@ferretry/kernel/contract';
import type { CallMeterRow } from '../../../contract/call-meter.ts';
import type { MeterRow } from './meter.ts';

export const KEEP = { days: 30, rows: 2_000_000, step: 5_000, answer: 20_000 } as const;
const HOW = ['own', 'shared', 'none'] as const;

interface Stored {
  off: number;
  start: number;
  end: number | null;
  cpu: number | null;
  peak: number | null;
  how: number;
  looks: number;
}

export class RowsStore {
  constructor(
    private readonly db: SqliteHandle,
    private readonly keep: { readonly days: number; readonly rows: number; readonly step: number } = KEEP,
  ) {
    db.run(
      'CREATE TABLE IF NOT EXISTS calls (ferret TEXT NOT NULL, file TEXT NOT NULL, off INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER, cpu INTEGER, peak INTEGER, how INTEGER NOT NULL, looks INTEGER NOT NULL)',
    );
    db.run('CREATE INDEX IF NOT EXISTS calls_file ON calls (ferret, file, off)');
    db.run('CREATE INDEX IF NOT EXISTS calls_start ON calls (start)');
  }

  /** One transaction for a whole batch. */
  write(rows: readonly MeterRow[]): void {
    if (rows.length === 0) return;
    this.db.transaction(() => {
      for (const r of rows)
        this.db.run('INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          r.ferret,
          r.file,
          r.offset,
          r.start,
          r.end,
          r.cpuMs,
          r.peakBytes,
          HOW.indexOf(r.how),
          r.looks,
        ]);
    });
  }

  rows(ferret: string, file: string): CallMeterRow[] {
    return this.db
      .query<Stored>(
        'SELECT off, start, end, cpu, peak, how, looks FROM calls WHERE ferret = ? AND file = ? ORDER BY off LIMIT ?',
        [ferret, file, KEEP.answer],
      )
      .map(r => ({
        offset: r.off,
        start: r.start,
        end: r.end,
        cpuMs: r.cpu,
        peakBytes: r.peak,
        how: HOW[r.how] ?? 'none',
        looks: r.looks,
      }));
  }

  /** Drops a ferret's rows, one step; true while more remain. */
  removeFerret(ferret: string): boolean {
    return this.step('DELETE FROM calls WHERE rowid IN (SELECT rowid FROM calls WHERE ferret = ? LIMIT ?)', [
      ferret,
      this.keep.step,
    ]);
  }

  /** Drops the oldest rows past the age or the count, one step; true while more remain. */
  trim(now: number): boolean {
    const old = this.step('DELETE FROM calls WHERE rowid IN (SELECT rowid FROM calls WHERE start < ? LIMIT ?)', [
      now - this.keep.days * 86_400_000,
      this.keep.step,
    ]);
    if (old) return true;
    // The span of row ids bounds the count from above without reading a row: a few extra rows go early, never too many stay.
    const [{ n = 0 } = {}] = this.db.query<{ n: number | null }>('SELECT MAX(rowid) - MIN(rowid) + 1 AS n FROM calls');
    if ((n ?? 0) <= this.keep.rows) return false;
    return this.step('DELETE FROM calls WHERE rowid IN (SELECT rowid FROM calls ORDER BY rowid LIMIT ?)', [
      this.keep.step,
    ]);
  }

  private step(sql: string, params: readonly unknown[]): boolean {
    return this.db.run(sql, params).changes >= this.keep.step;
  }
}
