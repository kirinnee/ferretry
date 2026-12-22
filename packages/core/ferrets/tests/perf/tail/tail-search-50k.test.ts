/**
 * Searching the Tail log on 50,000 rows: what ONE page of a search costs, warm, and how many pages the worst case (no hit anywhere)
 * needs to walk a ferret's whole log. A page is one bounded look (2,000 rows or 8 MiB of bodies, whichever comes first, at most 50
 * hits): the cost must not grow with the log, and a walk must end. Seeded like a real log: rows of about 1.5 KiB, 2% of them tool
 * results of 64 KiB, five ferrets sharing the one table (a big one of 40,000 rows, four of 2,500). Report-only timings are printed;
 * the p95 budget (150 ms a page, over 100 warm reads per query) is asserted. WHAT THIS MEASURES: the Tail log reader's SQL on an
 * in-process SQLite database — NOT the Tail host's worker, the bus, the mirror, the daemon's masking or the HTTP route, which each add
 * their own time on top. Run on a test server (`remote.sh`): it builds about 140 MiB of database.
 */
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { STANDARD_SCHEMA } from '@ferretry/kernel/worker-db';
import { TAIL_LOG_SCHEMA, TAIL_LOG_FORMAT } from '../../../daemon/lib/tail-log/schema.ts';
import { createTailLogReader, SEARCH_ROWS } from '../../../daemon/lib/tail-log/reader.ts';
import type { FerretId } from '../../../contract/index.ts';

const BIG = 40_000;
const SMALL = 2_500;
const FERRETS = ['f0', 'f1', 'f2', 'f3', 'f4'] as const;
const PAGE_BUDGET_MS = 150;
/** Enough warm reads per query for a real 95th percentile (the 96th of 100 sorted), not a maximum. */
const READS = 100;

const WORDS = [
  'parser',
  'deploy',
  'the',
  'build',
  'cache',
  'rewrite',
  'module',
  'branch',
  'review',
  'merge',
  'runtime',
  'socket',
  'daemon',
  'ferret',
  'timeout',
  'schema',
  'token',
  'queue',
  'render',
  'commit',
  'release',
  'failure',
  'retry',
  'config',
  'gateway',
  'Zürich',
  'München',
  'naïve',
  'richness',
] as const;

/** A deterministic body of about `bytes` characters of JSON text: `{ "text": "…" }`. */
function bodyOf(seed: number, bytes: number): string {
  let state = seed * 2654435761;
  const words: string[] = [];
  let length = 0;
  while (length < bytes) {
    state = (state * 1103515245 + 12345) >>> 0;
    const word = WORDS[state % WORDS.length] as string;
    words.push(word);
    length += word.length + 1;
  }
  return JSON.stringify({ text: words.join(' ') });
}

function seeded(): Database {
  const db = new Database(':memory:');
  for (const statement of [...STANDARD_SCHEMA, ...TAIL_LOG_SCHEMA]) db.run(statement);
  const insert = db.prepare(
    `INSERT INTO tail_log (ferret, epoch, v, record_id, kind, body, size, at, src_offset, src_identity, src_start)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, 0, '', 0)`,
  );
  const light = Array.from({ length: 16 }, (_, i) => bodyOf(i + 1, 1_500));
  const heavy = bodyOf(99, 64 * 1024);
  db.transaction(() => {
    const counts = new Map<string, number>(FERRETS.map(name => [name, 0]));
    const total = BIG + 4 * SMALL;
    // The rows of the five ferrets interleave in time, so one ferret's rows are spread over the table's pages.
    for (let n = 0; n < total; n += 1) {
      const name = n % 25 < 20 ? 'f0' : (FERRETS[1 + (n % 4)] as string);
      const v = (counts.get(name) ?? 0) + 1;
      if (v > (name === 'f0' ? BIG : SMALL)) continue;
      counts.set(name, v);
      const isHeavy = n % 50 === 7;
      const body = isHeavy ? heavy : (light[n % light.length] as string);
      insert.run(
        name,
        v,
        `${name}-r${v}`,
        isHeavy ? 'tool-result' : n % 3 === 0 ? 'user' : 'assistant-text',
        body,
        body.length,
        n,
      );
    }
    for (const name of FERRETS)
      db.run(
        'INSERT INTO tail_view (ferret, epoch, v, registers, cursors, bytes, format) VALUES (?, 1, ?, ?, ?, 0, ?)',
        [name, counts.get(name) ?? 0, '{}', '{}', TAIL_LOG_FORMAT],
      );
  })();
  return db;
}

const percentile = (values: readonly number[], share: number): number =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0;

describe('search on a 50,000-row Tail log', () => {
  test('a page costs at most 150 ms at p95, warm; a walk with no hit ends in a bounded number of pages', async () => {
    const db = seeded();
    const rows = (db.query('SELECT COUNT(*) AS c FROM tail_log').get() as { c: number }).c;
    const size = (db.query('SELECT SUM(size) AS s FROM tail_log').get() as { s: number }).s;
    console.log(`tail-search seeded ${rows} rows, ${(size / 1024 / 1024).toFixed(0)} MiB of bodies`);
    expect(rows).toBeGreaterThanOrEqual(49_000);
    const worker = {
      read: async <Row>(sql: string, params: readonly unknown[] = []) => ({
        ok: true as const,
        value: db.query(sql).all(...(params as never[])) as Row[],
      }),
      page: async <Row>(sql: string, params: readonly unknown[] = []) => ({
        ok: true as const,
        value: db.query(sql).all(...(params as never[])) as Row[],
      }),
    };
    const reader = createTailLogReader(worker as never);
    const oak = 'f0' as FerretId;
    const ALL = ['user', 'assistant-text', 'tool-call', 'tool-result'] as const;
    const queries = [
      ['a miss (no row holds it)', 'qqzzxxnotthere'],
      ['a common word (a hit in nearly every row)', 'the'],
      ['a non-ASCII query (narrowed by its ASCII run)', 'Zürich'],
    ] as const;
    // Warm the page cache and the statements once.
    for (const [, text] of queries) await reader.search(oak, { text, kinds: ALL, before: undefined });
    let worst = 0;
    for (const [name, text] of queries) {
      const times: number[] = [];
      for (let read = 0; read < READS; read += 1) {
        const started = performance.now();
        const found = await reader.search(oak, { text, kinds: ALL, before: undefined });
        times.push(performance.now() - started);
        if (!found.ok) throw new Error('the search was refused');
      }
      const p95 = percentile(times, 0.95);
      worst = Math.max(worst, p95);
      console.log(
        `tail-search page (reader only), ${name}: p50 ${percentile(times, 0.5).toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${Math.max(...times).toFixed(1)} ms over ${READS} warm reads`,
      );
    }
    // The worst case: nothing matches, so the whole log of the big ferret is walked, one page after another.
    let pages = 0;
    let scanned = 0;
    let before: { epoch: number; seq: number } | undefined;
    const walk: number[] = [];
    for (;;) {
      const started = performance.now();
      const found = await reader.search(oak, { text: 'qqzzxxnotthere', kinds: ALL, before });
      walk.push(performance.now() - started);
      if (!found.ok) throw new Error('the search was refused');
      pages += 1;
      scanned += found.value.scanned;
      if (found.value.more === null) break;
      before = found.value.more;
    }
    // A walk has only about 20 pages, too few for a 95th percentile: its slowest page is the number reported and asserted.
    const slowest = Math.max(...walk);
    console.log(
      `tail-search walk (reader only) with no hit over ${BIG} rows of one ferret: ${pages} pages, ${scanned} rows scanned, page p50 ${percentile(walk, 0.5).toFixed(1)} ms, max ${slowest.toFixed(1)} ms; the whole 50k log is about ${Math.ceil((rows * pages) / BIG)} pages at 2,000 rows a page`,
    );
    expect(scanned).toBe(BIG);
    expect(pages).toBeLessThanOrEqual(Math.ceil(BIG / SEARCH_ROWS) + 5);
    expect(pages).toBeLessThanOrEqual(25);
    expect(worst).toBeLessThanOrEqual(PAGE_BUDGET_MS);
    expect(slowest).toBeLessThanOrEqual(PAGE_BUDGET_MS);
  }, 300_000);
});
