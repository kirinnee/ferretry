import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { ConversationIndex } from '../../../daemon/links/lib/conversation-index.ts';
import { memorySqlite, PARSERS } from '../../support/history-tree.ts';

const ROWS = 10_000;
const WORDS = ['login', 'billing', 'refactor', 'invoice', 'deploy', 'cache', 'search', 'render', 'schema', 'upgrade'];

/** The size of the owner's store (never-block §1.2): the bound a page must hold at. */
const OWNER_ROWS = 66_000;

/** Calls per kind of read on the owner's store: a page on 66,000 rows is 1-5 ms and a search ~20 ms (indexed counts), so 11, judged by the p90. */
const PAGE_CALLS = P90_CALLS;

/** An index over `sqlite`, with no source to read. */
const indexOver = (sqlite: ReturnType<typeof memorySqlite>) =>
  new ConversationIndex({
    sqlite: () => sqlite,
    sources: async () => [],
    ferretNames: async () => new Map(),
    parsers: PARSERS,
    nowMs: () => 0,
  });

/** An index whose table holds `rows` synthetic rows, written by SQL (the updater's own reading is measured elsewhere). */
const synthetic = async (rows = ROWS, wideBytes = 0) => (await syntheticOver(rows, wideBytes)).index;

const syntheticOver = async (rows = ROWS, wideBytes = 0) => {
  const sqlite = memorySqlite();
  const index = indexOver(sqlite);
  await index.refresh();
  // The padding makes each row as wide as a real conversation's search text (~200 B of it, ~600 B a row on the owner's store), so
  // a read that visits a row to test one column costs what it costs there.
  const wide = 'x'.repeat(wideBytes);
  const kinds = ['computer', 'ferret-home', 'pool'] as const;
  sqlite.transaction(() => {
    for (let i = 0; i < rows; i += 1) {
      const preview = `${WORDS[i % 10]} the ${WORDS[(i * 7) % 10]} module number ${i}`;
      const project = `/work/project-${i % 40}`;
      sqlite.run(
        `INSERT INTO conv (harness, kind, label, path, id, size, mtime_ms, scanned, head_sha, ok, project, file_title, index_title,
           title, ferret_id, ferret_name, preview, latest, first_at, last_at, turns, turns_at_least, model, hay)
         VALUES (?, ?, ?, ?, ?, 1000, ?, 1000, 'x', 1, ?, NULL, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, 4, 0, NULL, ?)`,
        [
          i % 3 === 0 ? 'codex' : 'claude-code',
          kinds[i % 3],
          'src',
          `projects/p/${i}.jsonl`,
          // Every 5th row shares an id with an earlier one (the dedupe itself is proved in conversation-index.test.ts).
          `id-${i % 5 === 0 ? i - (i % 3) : i}`,
          1_770_000_000_000 + i * 60_000,
          project,
          preview,
          1_770_000_000_000 + i * 60_000,
          1_770_000_000_000 + i * 60_000,
          `\n\n${preview}\n\n${project}`.toLowerCase() + wide,
        ],
      );
    }
  });
  return { index, sqlite };
};

/** A third of the fixture's rows are `codex`'s, the rest `claude-code`'s. */
const HARNESS_ROWS = { codex: OWNER_ROWS / 3, 'claude-code': (OWNER_ROWS * 2) / 3 } as const;

/**
 * How much search text pads each row, in bytes. The owner's live store (1,022 rows, 2026-12-18) holds search text of 201 B on
 * average (383 B at most) in rows of 674 B on average (1,065 B at most): the name and preview are capped at 120 characters, so it
 * is not the whole of what was said. The fixture's own text is ~80 B, so 500 B more makes a row ~600 B, and the harness case is
 * still red before the index (72-80 ms against its 50 ms budget).
 */
const WIDE_ROW_BYTES = 500;

/**
 * The budget of the harness case, tighter than the 50 ms every page holds to. At the owner's real row width a harness page that
 * reads every row of the harness (before the index) is 26-36 ms on 66,000 in-memory rows: under 50 ms, so only a budget it can
 * break proves the index. After it the same calls are 1-4 ms, so 15 ms leaves 4x for a loaded runner and fails the scan every time.
 */
const HARNESS_BUDGET_MS = 15;

const median = (samples: number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)] as number;

describe('querying a big index', () => {
  test(`${ROWS} rows answer a two-word search with a floor date and a limit in under 50 ms`, async () => {
    const index = await synthetic();
    const run = () => {
      const start = performance.now();
      const answer = index.query({
        words: ['login', 'module'],
        sinceMs: 1_770_000_000_000 + (ROWS / 2) * 60_000,
        limit: 50,
      });
      return { ms: performance.now() - start, answer };
    };
    run(); // warm the statement cache
    const samples = Array.from({ length: 9 }, () => run());
    const { answer } = samples[0] as ReturnType<typeof run>;
    expect(answer.conversations.length).toBe(50);
    expect(answer.matched).toBeGreaterThan(50);
    // Newest first.
    const times = answer.conversations.map(each => Date.parse(each.row.lastActivityAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(median(samples.map(each => each.ms))).toBeLessThan(50);
  });

  test('an unfiltered newest-50 listing and a single-conversation lookup are just as quick', async () => {
    const index = await synthetic();
    const { durations, last } = timeCallsSync(() => ({
      newest: index.query({ limit: 50 }),
      found: index.get('claude-code', 'id-1'),
    }));
    console.info(describeCalls(durations, 50));
    expect(last.newest.conversations).toHaveLength(50);
    expect(last.found?.row.id).toBe('id-1');
    expect(callProblems(durations, 50)).toEqual([]);
  });

  test(`on ${OWNER_ROWS} rows no page, cursor page or search takes over 50 ms: a request never reads them all (never-block §1.2)`, async () => {
    const index = await synthetic(OWNER_ROWS);
    /** Every call's time of one kind of read, after one warm-up that fills the statement cache. */
    const calls = (read: () => unknown): readonly number[] => {
      read(); // warm the statement cache
      return timeCallsSync(read, PAGE_CALLS).durations;
    };
    const first = index.query({ limit: 50 });
    expect(first.conversations).toHaveLength(50);
    expect(first.matched).toBe(OWNER_ROWS);
    const cursor = first.next ?? '';
    expect(cursor).not.toBe('');
    const words = ['login', 'module'];
    const searchCursor = index.query({ words, limit: 50 }).next;
    const timings = {
      first: calls(() => index.query({ limit: 50 })),
      afterCursor: calls(() => index.query({ limit: 50, cursor })),
      search: calls(() => index.query({ words, limit: 50 })),
      searchAfterCursor: calls(() => index.query({ words, limit: 50, cursor: searchCursor })),
    };
    for (const [page, durations] of Object.entries(timings)) console.info(`${page}: ${describeCalls(durations, 50)}`);
    // Named with their problems, so a failure says which page was slow and by how much.
    expect(
      Object.entries(timings).flatMap(([page, durations]) =>
        callProblems(durations, 50).map(problem => `${page}: ${problem}`),
      ),
    ).toEqual([]);
  });

  test(`on ${OWNER_ROWS} rows one settle of the winners, with a few dozen conversations changed, takes under 150 ms`, async () => {
    const { sqlite } = await syntheticOver(OWNER_ROWS, WIDE_ROW_BYTES);
    const settle = async (): Promise<number> => {
      // A run that stopped before it settled (the marker) is what the next open settles: the daemon's main thread is held for it.
      sqlite.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
      const reopened = indexOver(sqlite);
      const start = performance.now();
      await reopened.refresh();
      return performance.now() - start;
    };
    await settle(); // the first settle flips every duplicate of the fixture; it is the one-time cost, not a refresh's
    const durations: number[] = [];
    for (let run = 0; run < PAGE_CALLS; run += 1) {
      // 50 conversations written again later, each the newer copy of a held one: the old copy stops winning.
      sqlite.run(
        `INSERT INTO conv (harness, kind, label, path, id, size, mtime_ms, scanned, head_sha, ok, project, preview, first_at, last_at, turns, turns_at_least, hay)
         SELECT harness, kind, label, path || '.' || ?, id, size, mtime_ms, scanned, head_sha, ok, project, preview, first_at,
           last_at + 1000000000 + ? * 1000, turns, turns_at_least, hay FROM conv WHERE win = 1 AND rowid % 1300 = ? LIMIT 50`,
        [run, run, 7 + run],
      );
      durations.push(await settle());
    }
    console.info(`settle: ${describeCalls(durations, 150)}`);
    expect(callProblems(durations, 150)).toEqual([]);
  });

  test(`on ${OWNER_ROWS} wide rows a listing of one harness (its count, its first page, its cursor page) and a lookup by id alone take under ${HARNESS_BUDGET_MS} ms`, async () => {
    const index = await synthetic(OWNER_ROWS, WIDE_ROW_BYTES);
    const calls = (read: () => unknown): readonly number[] => {
      read(); // warm the statement cache
      return timeCallsSync(read, PAGE_CALLS).durations;
    };
    const timings: Record<string, readonly number[]> = {};
    for (const harness of ['codex', 'claude-code'] as const) {
      // The first page counts every row of the harness; it is the page that read each one to test the harness.
      const first = index.query({ limit: 50, harness });
      expect(first.matched).toBe(HARNESS_ROWS[harness]);
      expect(first.conversations).toHaveLength(50);
      expect(first.conversations.every(each => each.row.harness === harness)).toBe(true);
      const cursor = first.next ?? '';
      expect(cursor).not.toBe('');
      timings[`first(${harness})`] = calls(() => index.query({ limit: 50, harness }));
      timings[`afterCursor(${harness})`] = calls(() => index.query({ limit: 50, harness, cursor }));
    }
    // A conversation by its id, whichever harness wrote it (no harness to seek by).
    expect(index.get(undefined, 'id-1001')?.row.id).toBe('id-1001');
    timings['get(no harness)'] = calls(() => index.get(undefined, 'id-1001'));
    for (const [page, durations] of Object.entries(timings))
      console.info(`${page}: ${describeCalls(durations, HARNESS_BUDGET_MS)}`);
    expect(
      Object.entries(timings).flatMap(([page, durations]) =>
        callProblems(durations, HARNESS_BUDGET_MS).map(problem => `${page}: ${problem}`),
      ),
    ).toEqual([]);
  });

  test(`on ${OWNER_ROWS} wide rows a listing of one harness among some kinds (its count, its first page, its cursor page) takes under 50 ms`, async () => {
    const index = await synthetic(OWNER_ROWS, WIDE_ROW_BYTES);
    const calls = (read: () => unknown): readonly number[] => {
      read(); // warm the statement cache
      return timeCallsSync(read, PAGE_CALLS).durations;
    };
    const timings: Record<string, readonly number[]> = {};
    // The listings a "Ferretry's own" or "this computer" source asks for: the newest copy among those kinds is the one listed, so
    // it is decided per row, not by the settled flag. In the fixture `codex` rows are all `computer`, the rest `ferret-home`/`pool`.
    const asks = [
      { harness: 'codex', kinds: ['computer'] },
      { harness: 'claude-code', kinds: ['ferret-home', 'pool'] },
      { harness: 'claude-code', kinds: ['pool'] },
    ] as const;
    for (const { harness, kinds } of asks) {
      const label = `${harness}/${kinds.join('+')}`;
      const first = index.query({ limit: 50, harness, kinds });
      expect(first.conversations).toHaveLength(50);
      expect(first.conversations.every(each => each.row.harness === harness)).toBe(true);
      const cursor = first.next ?? '';
      expect(cursor).not.toBe('');
      timings[`first(${label})`] = calls(() => index.query({ limit: 50, harness, kinds }));
      timings[`afterCursor(${label})`] = calls(() => index.query({ limit: 50, harness, kinds, cursor }));
      // No page rows to read: what is left is the count of the listed rows and the count of the skipped ones.
      timings[`count(${label})`] = calls(() => index.query({ limit: 0, harness, kinds }));
    }
    for (const [page, durations] of Object.entries(timings)) console.info(`${page}: ${describeCalls(durations, 50)}`);
    expect(
      Object.entries(timings).flatMap(([page, durations]) =>
        callProblems(durations, 50).map(problem => `${page}: ${problem}`),
      ),
    ).toEqual([]);
  });
});
