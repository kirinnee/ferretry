import { describe, expect, test } from 'bun:test';
import { ConversationIndex } from '../../../daemon/links/lib/conversation-index.ts';
import { memorySqlite, PARSERS } from '../../support/history-tree.ts';

const ROWS = 10_000;
const WORDS = ['login', 'billing', 'refactor', 'invoice', 'deploy', 'cache', 'search', 'render', 'schema', 'upgrade'];

/** The size of the owner's store (never-block §1.2): the bound a page must hold at. */
const OWNER_ROWS = 66_000;

/** An index whose table holds `rows` synthetic rows, written by SQL (the updater's own reading is measured elsewhere). */
const synthetic = async (rows = ROWS) => {
  const sqlite = memorySqlite();
  const index = new ConversationIndex({
    sqlite: () => sqlite,
    sources: async () => [],
    ferretNames: async () => new Map(),
    parsers: PARSERS,
    nowMs: () => 0,
  });
  await index.refresh();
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
          `\n\n${preview}\n\n${project}`.toLowerCase(),
        ],
      );
    }
  });
  return index;
};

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
    const start = performance.now();
    const newest = index.query({ limit: 50 });
    const found = index.get('claude-code', 'id-1');
    const ms = performance.now() - start;
    expect(newest.conversations).toHaveLength(50);
    expect(found?.row.id).toBe('id-1');
    expect(ms).toBeLessThan(50);
  });

  test(`on ${OWNER_ROWS} rows no page, cursor page or search takes over 50 ms: a request never reads them all (never-block §1.2)`, async () => {
    const index = await synthetic(OWNER_ROWS);
    const slowest = (read: () => unknown): number => {
      read(); // warm the statement cache
      return Math.max(
        ...Array.from({ length: 9 }, () => {
          const start = performance.now();
          read();
          return performance.now() - start;
        }),
      );
    };
    const first = index.query({ limit: 50 });
    expect(first.conversations).toHaveLength(50);
    expect(first.matched).toBe(OWNER_ROWS);
    const cursor = first.next ?? '';
    expect(cursor).not.toBe('');
    const words = ['login', 'module'];
    const searchCursor = index.query({ words, limit: 50 }).next;
    const timings = {
      first: slowest(() => index.query({ limit: 50 })),
      afterCursor: slowest(() => index.query({ limit: 50, cursor })),
      search: slowest(() => index.query({ words, limit: 50 })),
      searchAfterCursor: slowest(() => index.query({ words, limit: 50, cursor: searchCursor })),
    };
    // Named with their milliseconds, so a failure says which page was slow and by how much.
    expect(Object.entries(timings).filter(([, ms]) => ms >= 50)).toEqual([]);
  });
});
