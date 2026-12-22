/** The meter's rows on disk (docs/call-meter.md): numbers and words of a closed list, kept 30 days, 2,000,000 rows and about 500 MB, oldest first in steps of 5,000. */
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { CALL_WORDS, type CallMeterRow, type CallTreeStack, type CallWord } from '../../../contract/call-meter.ts';
import type { MeterRow } from './meter.ts';

const KEEP = { days: 30, rows: 2_000_000, step: 5_000, answer: 20_000, bytes: 500_000_000 } as const;
const HOW = ['seen', 'shared', 'none'] as const;
const WHY = [null, 'together', 'other', 'running', 'short'] as const;

interface Stored {
  off: number;
  start: number;
  end: number | null;
  cpu: number | null;
  peak: number | null;
  seen: number | null;
  how: number;
  why: number;
  tree: string | null;
  away: number | null;
}

const WORDS: ReadonlySet<string> = new Set(CALL_WORDS);

/** A tree as text: stacks split by `;`, a stack as `direnv>bash>bun,<cpu ms>,<seen ms>,<self ms>,<peak bytes or ->`. Only closed words and numbers, so there is nothing to escape. */
export function encodeTree(tree: readonly CallTreeStack[]): string {
  return tree.map(s => [s.words.join('>'), s.cpuMs, s.seenMs, s.selfMs, s.peakBytes ?? '-'].join(',')).join(';');
}

/** The tree of a stored text; a stack that does not read is left out, a word not on the list is `other` (never a guess at what it was). */
export function decodeTree(text: string): CallTreeStack[] {
  const out: CallTreeStack[] = [];
  for (const part of text.split(';')) {
    const [words, cpu, seen, self, peak] = part.split(',');
    const [cpuMs, seenMs, selfMs] = [Number(cpu), Number(seen), Number(self)];
    const peakBytes = peak === '-' ? null : Number(peak);
    if (!words || ![cpuMs, seenMs, selfMs].every(Number.isSafeInteger)) continue;
    if (peakBytes !== null && !Number.isSafeInteger(peakBytes)) continue;
    const list = words.split('>').map(w => (WORDS.has(w) ? (w as CallWord) : 'other'));
    out.push({ words: list, cpuMs, seenMs, selfMs, peakBytes });
  }
  return out;
}

export class RowsStore {
  constructor(
    private readonly db: SqliteHandle,
    private readonly keep: {
      readonly days: number;
      readonly rows: number;
      readonly step: number;
      /** What the rows may hold (data pages in use, indexes included); default {@link KEEP}.bytes. */
      readonly bytes?: number;
    } = KEEP,
  ) {
    db.run(
      'CREATE TABLE IF NOT EXISTS calls (ferret TEXT NOT NULL, file TEXT NOT NULL, off INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER, cpu INTEGER, peak INTEGER, seen INTEGER, how INTEGER NOT NULL, why INTEGER NOT NULL, tree TEXT, away INTEGER)',
    );
    // A call is one row: one heard again (a tail that started over) leaves the first.
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS calls_one ON calls (ferret, file, off)');
    db.run('CREATE INDEX IF NOT EXISTS calls_start ON calls (start)');
  }
  /** One transaction for a whole batch. */
  write(rows: readonly MeterRow[]): true {
    if (rows.length === 0) return true;
    this.db.transaction(() => {
      for (const r of rows) {
        const p = [r.ferret, r.file, r.offset, r.start, r.end, r.cpuMs, r.peakBytes, r.seenMs];
        this.db.run('INSERT OR IGNORE INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          ...p,
          HOW.indexOf(r.how),
          WHY.indexOf(r.why),
          r.tree === null ? null : encodeTree(r.tree),
          r.away === null ? null : Number(r.away),
        ]);
      }
    });
    return true;
  }
  rows(ferret: string, file: string): CallMeterRow[] {
    const sql =
      'SELECT off, start, end, cpu, peak, seen, how, why, tree, away FROM calls WHERE ferret = ? AND file = ? ORDER BY off LIMIT ?';
    return this.db.query<Stored>(sql, [ferret, file, KEEP.answer]).map(r => ({
      offset: r.off,
      start: r.start,
      end: r.end,
      cpuMs: r.cpu,
      peakBytes: r.peak,
      seenMs: r.seen,
      how: HOW[r.how] ?? 'none',
      why: WHY[r.why] ?? null,
      tree: r.tree === null ? null : decodeTree(r.tree),
      away: r.away === null ? null : r.away === 1,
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
    // Row ids only grow, so those past the newest `rows` ids are the oldest rows: they go, one step at a time.
    const over = 'SELECT rowid FROM calls WHERE rowid <= (SELECT MAX(rowid) FROM calls) - ? LIMIT ?';
    if (this.step(`DELETE FROM calls WHERE rowid IN (${over})`, [this.keep.rows, this.keep.step])) return true;
    // Rows have a size too (a tree can be 2 KB): past the byte limit the oldest rows go, one step at a time.
    if (this.usedBytes() <= (this.keep.bytes ?? KEEP.bytes)) return false;
    this.db.run('DELETE FROM calls WHERE rowid IN (SELECT rowid FROM calls ORDER BY rowid LIMIT ?)', [this.keep.step]);
    return true;
  }
  /** What the rows hold now: the pages in use (the free ones a delete leaves are not counted: they are used again). */
  usedBytes(): number {
    const one = (pragma: string): number =>
      Object.values(this.db.query<Record<string, number>>(`PRAGMA ${pragma}`)[0] ?? {})[0] ?? 0;
    return (one('page_count') - one('freelist_count')) * one('page_size');
  }
  private step(sql: string, params: readonly unknown[]): boolean {
    return this.db.run(sql, params).changes >= this.keep.step;
  }
}
