import { describe, expect, test } from 'bun:test';
import type { ApiRequest } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { ConversationIndex, type IndexSource } from '../../../daemon/links/lib/conversation-index.ts';
import { LinkService } from '../../../daemon/links/lib/service.ts';
import { linkRoutes } from '../../../daemon/links/routes.ts';
import { claudeRecord, MemoryHistory, memorySqlite, PARSERS } from '../../support/history-tree.ts';

const idOf = (n: number) => `3b1a4a52-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pathOf = (n: number) => `projects/-work-app/${idOf(n)}.jsonl`;
/** Four conversations share each minute, so the order below the time is the row's own. */
const at = (n: number) => new Date(Date.UTC(2026, 1, 1, 9, 0) + Math.floor(n / 4) * 60_000).toISOString();
const talk = (n: number, word = 'task') =>
  `${claudeRecord('user', `${word} k${String(n).padStart(4, '0')}x for the login page`, at(n))}\n${claudeRecord('assistant', 'done', at(n))}\n`;

const store = (count: number) => {
  const owner = new MemoryHistory();
  for (let n = 0; n < count; n++) owner.set(pathOf(n), talk(n));
  const sources: IndexSource[] = [
    { harness: 'claude-code', parser: 'claude', kind: 'computer', label: 'owner', files: owner },
  ];
  return { owner, sources };
};

const indexOver = (sources: IndexSource[], sqlite = memorySqlite(), yieldToLoop?: () => Promise<void>) => ({
  sqlite,
  index: new ConversationIndex({
    sqlite: () => sqlite,
    sources: async () => sources,
    ferretNames: async () => new Map(),
    parsers: PARSERS,
    nowMs: () => 0,
    ...(yieldToLoop === undefined ? {} : { yieldToLoop }),
  }),
});

const serviceOver = (index: ConversationIndex) =>
  new LinkService({
    index,
    owners: async () => new Map(),
    previewer: { preview: async () => undefined },
    ledger: { read: async () => ({ format: 1 as const, links: [] }), add: async () => undefined },
    keeper: { keep: async () => Promise.reject(new Error('not used')) },
    copier: { copy: async () => Promise.reject(new Error('not used')) },
    now: () => '2026-02-02T00:00:00.000Z' as Instant,
  });

describe('a listing and a history page', () => {
  test('a listing without a limit is one page of 50, and says there is more', async () => {
    const { sources } = store(120);
    const { index } = indexOver(sources);
    await index.refresh();
    const listing = await serviceOver(index).list({});
    expect(listing.conversations).toHaveLength(50);
    expect(listing.matched).toBe(120);
    expect(listing.next).toBeDefined();
    const history = await serviceOver(index).history({});
    expect(history.entries).toHaveLength(50);
    expect(history.next).toBeDefined();
  });

  test('the cursor walks every row exactly once, newest first, and only the first page counts', async () => {
    const { sources } = store(120);
    const { index } = indexOver(sources);
    await index.refresh();
    const service = serviceOver(index);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const page = await service.list({ limit: 25, ...(cursor === undefined ? {} : { cursor }) });
      if (cursor !== undefined) expect(page.matched).toBeUndefined();
      seen.push(...page.conversations.map(row => row.id));
      cursor = page.next;
      if (cursor === undefined) break;
    }
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
    const times = (await service.list({ limit: 120 })).conversations.map(row => row.lastActivityAt);
    expect(times).toEqual([...times].sort().reverse());
    expect((await service.list({ limit: 120 })).next).toBeUndefined();
  });

  test('a row rewritten while a caller is paging is never lost (it may be seen twice)', async () => {
    const { sources, owner } = store(120);
    const { index } = indexOver(sources);
    await index.refresh();
    const service = serviceOver(index);
    const first = await service.list({ limit: 50 });
    // Ten rows the caller has not reached are written again (the same words, a new modification time): each gets a new row id.
    for (let n = 0; n < 10; n++) owner.set(pathOf(n), talk(n));
    await index.refresh();
    const seen = new Set(first.conversations.map(row => row.id));
    for (let cursor = first.next; cursor !== undefined; ) {
      const page = await service.list({ limit: 50, cursor });
      for (const row of page.conversations) seen.add(row.id);
      cursor = page.next;
    }
    expect(seen.size).toBe(120);
  });

  test('a search is answered by the full-text table, finds a substring, and a word under three letters still works', async () => {
    const { sources } = store(120);
    const { index, sqlite } = indexOver(sources);
    await index.refresh();
    expect(sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv_fts')[0]?.n).toBe(120);
    const service = serviceOver(index);
    // Row 7 alone says "k0007x". A substring in the middle of a word matches, as the old matcher did, and every word must.
    expect((await service.list({ q: 'ogin pag' })).matched).toBe(120);
    expect((await service.list({ q: 'k0007x' })).conversations.map(row => row.id)).toEqual([idOf(7)]);
    expect((await service.list({ q: '0007 LOGIN' })).conversations.map(row => row.id)).toEqual([idOf(7)]);
    // A word under three letters cannot be asked of a trigram table: it is looked for in the rows the others left.
    expect((await service.list({ q: 'k0007x ta' })).conversations.map(row => row.id)).toEqual([idOf(7)]);
    expect((await service.list({ q: 'k0007x qq' })).conversations).toEqual([]);
    expect((await service.list({ q: 'zzzz' })).conversations).toEqual([]);
    expect((await service.history({ q: 'k0019x' })).entries.map(entry => entry.id)).toEqual([idOf(19)]);
    // A deleted file leaves the table with its row.
    sources[0] && (sources[0].files as MemoryHistory).files.delete(pathOf(7));
    await index.refresh();
    expect((await service.list({ q: 'k0007x' })).conversations).toEqual([]);
    expect(sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv_fts')[0]?.n).toBe(119);
  });

  test('an index that predates the search table fills it in slices, and searches by instr until it has', async () => {
    const { sources } = store(1_100);
    const { index: before, sqlite } = indexOver(sources);
    await before.refresh();
    // What an index built before this table looks like: no table, no triggers, no fill marker.
    for (const drop of ['TRIGGER conv_search_in', 'TRIGGER conv_search_out', 'TABLE conv_fts'])
      sqlite.run(`DROP ${drop}`);
    let slices = 0;
    const { index } = indexOver(sources, sqlite, async () => {
      slices += 1;
    });
    // Not yet filled: the search still answers, by instr.
    expect(index.query({ words: ['k0077x'] }).conversations).toHaveLength(1);
    expect(slices).toBe(0);
    await index.refresh();
    expect(slices).toBeGreaterThan(2);
    expect(sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv_fts')[0]?.n).toBe(1_100);
    expect(sqlite.query<{ n: number }>("SELECT count(*) AS n FROM meta WHERE k LIKE 'fill_%'")[0]?.n).toBe(0);
    expect(index.query({ words: ['k0077x'] }).conversations).toHaveLength(1);
  });

  /** The same database, but a statement that mentions `needle` throws: a build with no trigram tokenizer, or a stop mid-way. */
  const failingOn = (needle: string, sqlite = memorySqlite()) => ({
    ...sqlite,
    run: (sql: string, params?: readonly unknown[]) => {
      if (sql.includes(needle)) throw new Error(`simulated: ${needle}`);
      return sqlite.run(sql, params);
    },
  });

  test('where the trigram table cannot be made, list, history and search still answer, and the failure is said once', async () => {
    const { sources } = store(30);
    const warnings: string[] = [];
    const sqlite = failingOn("tokenize='trigram'");
    const index = new ConversationIndex({
      sqlite: () => sqlite,
      sources: async () => sources,
      ferretNames: async () => new Map(),
      parsers: PARSERS,
      nowMs: () => 0,
      warn: message => warnings.push(message),
    });
    await index.refresh();
    const service = serviceOver(index);
    expect((await service.list({})).matched).toBe(30);
    expect((await service.history({})).entries).toHaveLength(30);
    expect((await service.list({ q: 'k0007x' })).conversations.map(row => row.id)).toEqual([idOf(7)]);
    expect((await service.history({ q: 'k0019x' })).entries.map(entry => entry.id)).toEqual([idOf(19)]);
    expect(
      sqlite.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'conv_search_%'")[0]?.n,
    ).toBe(0);
    expect(warnings.filter(message => message.includes('search table'))).toHaveLength(1);
  });

  test('the table, its triggers and the fill marker are one step: a stop between them leaves nothing marked complete', async () => {
    const { sources } = store(40);
    const { index: before, sqlite } = indexOver(sources);
    await before.refresh();
    for (const drop of ['TRIGGER conv_search_in', 'TRIGGER conv_search_out', 'TABLE conv_fts'])
      sqlite.run(`DROP ${drop}`);
    // The process stops after the table is made and before the fill is marked.
    const stopped = failingOn("'fill_next'", sqlite);
    const { index: interrupted } = indexOver(sources, stopped);
    expect(interrupted.query({ words: ['k0007x'] }).conversations).toHaveLength(1);
    expect(sqlite.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'conv_fts'")[0]?.n).toBe(
      0,
    );
    // The next start makes the table AND marks the fill, so the fill runs and the table ends up holding every row.
    const { index: next } = indexOver(sources, sqlite);
    await next.refresh();
    expect(sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv_fts')[0]?.n).toBe(40);
    expect(next.query({ words: ['k0007x'] }).conversations).toHaveLength(1);
  });
});

describe('the reads every page makes never scan the wide rows', () => {
  const plan = (sqlite: ReturnType<typeof memorySqlite>, sql: string): string =>
    sqlite
      .query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .map(row => row.detail)
      .join(' | ');

  test('the count of listed rows and the count of skipped ones are answered from an index alone', async () => {
    const { sources } = store(8);
    const { index, sqlite } = indexOver(sources);
    await index.refresh();
    expect(plan(sqlite, 'SELECT count(*) AS n FROM conv c WHERE c.ok = 1 AND c.win = 1')).toContain(
      'COVERING INDEX conv_by_win_ok',
    );
    expect(
      plan(sqlite, 'SELECT c.harness AS harness, count(*) AS n FROM conv c WHERE c.ok = 0 GROUP BY c.harness'),
    ).toContain('conv_skipped');
    // The winner lookup stays on (harness, id): a skipped-rows index must never be the planner's pick for it.
    expect(
      plan(
        sqlite,
        "SELECT 1 FROM conv e WHERE e.harness = 'claude-code' AND e.id = 'x' AND e.kind = 'computer' AND e.ok = 1",
      ),
    ).toContain('conv_by_id_harness');
  });

  test('a listing of one harness counts and pages from an index alone, and a lookup by id alone seeks', async () => {
    const { sources } = store(8);
    const { index, sqlite } = indexOver(sources);
    await index.refresh();
    const count = plan(sqlite, "SELECT count(*) AS n FROM conv c WHERE c.ok = 1 AND c.harness = 'codex' AND c.win = 1");
    expect(count).toContain('COVERING INDEX conv_by_win_ok_harness');
    const page = plan(
      sqlite,
      "SELECT c.* FROM conv c WHERE c.ok = 1 AND c.harness = 'codex' AND c.win = 1 ORDER BY c.last_at DESC, c.rowid LIMIT 51",
    );
    expect(page).toContain('conv_by_win_ok_harness');
    // Already in order: nothing is sorted after the seek.
    expect(page).not.toContain('TEMP B-TREE');
    // With no harness the page is ordered by the index without it, and that is still the pick.
    const open = plan(
      sqlite,
      'SELECT c.* FROM conv c WHERE c.ok = 1 AND c.win = 1 ORDER BY c.last_at DESC, c.rowid LIMIT 51',
    );
    expect(open).toContain('conv_by_win_ok');
    expect(open).not.toContain('conv_by_win_ok_harness');
    expect(open).not.toContain('TEMP B-TREE');
    expect(
      plan(sqlite, "SELECT c.* FROM conv c WHERE c.id = 'x' AND c.ok = 1 ORDER BY c.last_at DESC, c.rowid LIMIT 1"),
    ).toContain('conv_by_id_harness');
  });

  test('the same rows, order, counts and cursors come back with and without the harness indexes', async () => {
    const { sources } = store(40);
    const { index, sqlite } = indexOver(sources);
    await index.refresh();
    // Two harnesses: every third row is codex's.
    sqlite.run("UPDATE conv SET harness = 'codex' WHERE rowid % 3 = 0");
    const reads = () => {
      const pages = (harness: string | undefined) => {
        const out: unknown[] = [];
        let cursor: string | undefined;
        do {
          const page = index.query({
            limit: 7,
            ...(harness === undefined ? {} : { harness }),
            ...(cursor === undefined ? {} : { cursor }),
          });
          out.push(page);
          cursor = page.next;
        } while (cursor !== undefined);
        return out;
      };
      return JSON.stringify([
        pages('codex'),
        pages('claude-code'),
        pages(undefined),
        index.get(undefined, idOf(5)),
        index.get('claude-code', idOf(5)),
        index.get('codex', idOf(6)),
      ]);
    };
    const withIndexes = reads();
    expect(JSON.parse(withIndexes)[0]).toHaveLength(2); // 13 codex rows over pages of 7
    sqlite.run('DROP INDEX conv_by_win_ok_harness');
    sqlite.run('DROP INDEX conv_by_id_harness');
    sqlite.run('CREATE INDEX conv_by_id ON conv (harness, id)');
    expect(reads()).toBe(withIndexes);
  });

  test('an index built before these indexes existed gains them and drops the one they replace', async () => {
    const { sources } = store(8);
    const { index, sqlite } = indexOver(sources);
    await index.refresh();
    sqlite.run('DROP INDEX conv_by_win_ok');
    sqlite.run('DROP INDEX conv_skipped');
    sqlite.run('CREATE INDEX conv_by_win ON conv (win, last_at DESC)');
    sqlite.run('DROP INDEX conv_by_win_ok_harness');
    sqlite.run('DROP INDEX conv_by_id_harness');
    sqlite.run('CREATE INDEX conv_by_id ON conv (harness, id)');
    const { index: reopened } = indexOver(sources, sqlite);
    expect(reopened.query({ limit: 50 }).matched).toBe(8);
    const names = sqlite
      .query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'conv_%'")
      .map(row => row.name);
    expect(names).toContain('conv_by_win_ok');
    expect(names).toContain('conv_skipped');
    expect(names).toContain('conv_by_win_ok_harness');
    expect(names).toContain('conv_by_id_harness');
    expect(names).not.toContain('conv_by_win');
    expect(names).not.toContain('conv_by_id');
  });
});

/** The statement that settled the winners before it wrote only the flips: every row set, whether or not its flag changed. */
const SETTLE_EVERY_ROW = `UPDATE conv SET win = CASE WHEN ok = 1 AND NOT EXISTS (SELECT 1 FROM conv d WHERE d.harness = conv.harness AND d.id = conv.id
  AND d.ok = 1 AND d.rowid <> conv.rowid AND (d.last_at > conv.last_at OR (d.last_at = conv.last_at AND d.rowid < conv.rowid)))
  THEN 1 ELSE 0 END`;

describe('settling the winners writes only the rows that flip', () => {
  const insert = (
    sqlite: ReturnType<typeof memorySqlite>,
    i: number,
    lastAt: number,
    path = String(i),
    id = `id-${i % 60}`,
  ) =>
    sqlite.run(
      `INSERT INTO conv (harness, kind, label, path, id, size, mtime_ms, scanned, head_sha, ok, project, preview, first_at, last_at,
         turns, turns_at_least, hay) VALUES (?, 'computer', 'src', ?, ?, 1, 1, 1, 'x', ?, '/p', 'p', 1, ?, 1, 0, 'p')`,
      [Math.floor(i / 60) % 2 === 0 ? 'codex' : 'claude-code', `p/${path}.jsonl`, id, i % 11 === 0 ? 0 : 1, lastAt],
    );
  const winners = (sqlite: ReturnType<typeof memorySqlite>) =>
    sqlite
      .query<{ rowid: number; win: number }>('SELECT rowid, win FROM conv ORDER BY rowid')
      .map(row => `${row.rowid}:${row.win}`);
  /** What the whole-table statement leaves, from the state the table is in now (restored afterwards). */
  const oldWinners = (sqlite: ReturnType<typeof memorySqlite>) => {
    const before = sqlite.query<{ rowid: number; win: number }>('SELECT rowid, win FROM conv');
    sqlite.run(SETTLE_EVERY_ROW);
    const expected = winners(sqlite);
    for (const row of before) sqlite.run('UPDATE conv SET win = ? WHERE rowid = ?', [row.win, row.rowid]);
    return expected;
  };
  const settle = async (sqlite: ReturnType<typeof memorySqlite>) => {
    sqlite.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
    await indexOver([], sqlite).index.refresh();
  };

  test('the same winners as the statement that set every row, from a wrong state, and again after newer copies arrive', async () => {
    const { index, sqlite } = indexOver([]);
    await index.refresh();
    // 300 rows: 60 ids in 5 copies each, alternating between two harnesses (3 copies in one, 2 in the other), so every id is held
    // by both harnesses and only the copies of the same harness compete; ties in time inside a harness (the tie goes to the
    // earlier row), every 11th row skipped (ok = 0).
    for (let i = 0; i < 300; i += 1) {
      const copy = Math.floor(i / 60);
      const tier = [0, 2, 1, 2, 1][copy] as number;
      insert(sqlite, i, 1_000 + (i % 2 === 0 ? tier : 2 - tier));
    }
    // 40 conversations held once (some skipped), whose flags are as wrong as the rest: only a settle that also looks at the rows
    // with no other copy puts them right (a loser with no rival wins again, a skipped one that was winning stops).
    for (let i = 1_000; i < 1_040; i += 1) insert(sqlite, i, 1_000, String(i), `lone-${i}`);
    // Flags that are mostly wrong, so rows flip both ways.
    sqlite.run('UPDATE conv SET win = CASE WHEN rowid * 7 % 3 = 0 THEN 1 ELSE 0 END');
    const expected = oldWinners(sqlite);
    await settle(sqlite);
    expect(winners(sqlite)).toEqual(expected);
    // Not vacuous: copies lose, winners remain, and a skipped row never wins.
    const won = sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv WHERE win = 1')[0]?.n ?? 0;
    expect(won).toBeGreaterThan(0);
    expect(won).toBeLessThan(340);
    expect(sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv WHERE ok = 0 AND win = 1')[0]?.n).toBe(0);

    // Newer copies of 20 held conversations, and one skipped: the old winners stop winning, nothing else moves.
    for (let i = 300; i < 320; i += 1) insert(sqlite, i - 300 + 1, 50_000 + i, `new-${i}`);
    const settledBefore = winners(sqlite);
    const expectedAfter = oldWinners(sqlite);
    expect(expectedAfter).not.toEqual(settledBefore);
    await settle(sqlite);
    expect(winners(sqlite)).toEqual(expectedAfter);
    // Settled, a second settle changes nothing.
    await settle(sqlite);
    expect(winners(sqlite)).toEqual(expectedAfter);
  });
});

describe('a listing of some kinds', () => {
  const plan = (sqlite: ReturnType<typeof memorySqlite>, sql: string): string =>
    sqlite
      .query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .map(row => row.detail)
      .join(' | ');
  const KINDS = ['computer', 'ferret-home', 'pool'] as const;
  const insert = (sqlite: ReturnType<typeof memorySqlite>, i: number) =>
    sqlite.run(
      `INSERT INTO conv (harness, kind, label, path, id, size, mtime_ms, scanned, head_sha, ok, project, preview, first_at, last_at,
         turns, turns_at_least, hay) VALUES (?, ?, 'src', ?, ?, 1, 1, 1, 'x', ?, '/p', ?, 1, ?, 1, 0, ?)`,
      [
        i % 4 === 0 ? 'codex' : 'claude-code',
        KINDS[i % 3],
        `p/${i}.jsonl`,
        `id-${i % 70}`,
        i % 11 === 0 ? 0 : 1,
        `preview ${i}`,
        1_000 + (i % 13),
        `\n\npreview ${i}\n\n/p`,
      ],
    );
  /** The table as a run that settled its winners leaves it, and as a run that stopped before it settled finds it. */
  const settledAndUnsettled = async () => {
    const { index, sqlite } = indexOver([]);
    await index.refresh();
    // 280 rows: 70 ids in 4 copies each, spread over the kinds and two harnesses, ties in time, every 11th row skipped.
    sqlite.transaction(() => {
      for (let i = 0; i < 280; i += 1) insert(sqlite, i);
    });
    sqlite.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
    await indexOver([], sqlite).index.refresh(); // settles the winners and clears the marker
    const settled = indexOver([], sqlite).index;
    // Opened with the marker set, an index compares each row with its copies in the query: the answer the flag must equal.
    sqlite.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
    const unsettled = indexOver([], sqlite).index;
    void unsettled.built; // opens it now, while the marker is set
    sqlite.run("DELETE FROM meta WHERE k = 'winners_dirty'");
    return { settled, unsettled, sqlite };
  };

  test('the same rows, order, counts and cursors come back from the settled flag as from comparing every row with its copies', async () => {
    const { settled, unsettled, sqlite } = await settledAndUnsettled();
    const all = (target: ConversationIndex, harness: string | undefined, kinds: readonly (typeof KINDS)[number][]) => {
      const out: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page = target.query({
          limit: 7,
          kinds,
          ...(harness === undefined ? {} : { harness }),
          ...(cursor === undefined ? {} : { cursor }),
        });
        out.push(page);
        cursor = page.next;
      } while (cursor !== undefined);
      return out;
    };
    let pagesSeen = 0;
    for (const harness of [undefined, 'codex', 'claude-code', 'nobody'])
      for (const kinds of [
        ['computer'],
        ['ferret-home', 'pool'],
        ['pool'],
        ['computer', 'pool'],
        ['computer', 'ferret-home', 'pool'],
      ] as const) {
        const withFlag = all(settled, harness, kinds);
        expect(JSON.stringify(withFlag)).toBe(JSON.stringify(all(unsettled, harness, kinds)));
        pagesSeen += withFlag.length;
      }
    expect(pagesSeen).toBeGreaterThan(40);
    // Not vacuous: some copies lose among all kinds yet win among the kinds asked, and a count is not just the flagged rows.
    const losers = sqlite.query<{ n: number }>('SELECT count(*) AS n FROM conv WHERE win = 0 AND ok = 1')[0]?.n ?? 0;
    expect(losers).toBeGreaterThan(20);
    const flagged = settled.query({ kinds: ['pool'], limit: 1 }).matched ?? 0;
    expect(flagged).toBeGreaterThan(
      sqlite.query<{ n: number }>("SELECT count(*) AS n FROM conv WHERE win = 1 AND ok = 1 AND kind = 'pool'")[0]?.n ??
        0,
    );
  });

  test('a source-only cursor page stays in timestamp and row order across all harnesses without sorting either term', async () => {
    const { sqlite } = await settledAndUnsettled();
    const plans: string[] = [];
    const { index } = indexOver([], {
      ...sqlite,
      query: <Row>(sql: string, params: readonly unknown[] = []): readonly Row[] => {
        // Explain the page the caller actually runs, including its cursor and any index hint.
        if (sql.startsWith('SELECT c.*'))
          plans.push(
            sqlite
              .query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params)
              .map(row => row.detail)
              .join(' | '),
          );
        return sqlite.query<Row>(sql, params);
      },
    });
    // Both source filters omit a harness; use the route's default 50-row page on copies across harnesses and timestamp ties.
    for (const kinds of [['computer'], ['ferret-home', 'pool']] as const) {
      const first = index.query({ kinds, limit: 50 });
      expect(first.conversations).toHaveLength(50);
      expect(first.next).toBeDefined();
      plans.length = 0;
      expect(index.query({ kinds, limit: 50, cursor: first.next }).conversations.length).toBeGreaterThan(0);
      expect(plans).toHaveLength(1);
      // A sort of just the last order term also reads the whole timestamp group before returning the page.
      expect(plans[0]).not.toContain('TEMP B-TREE');
    }
  });

  test('a listing of some kinds is read from an index in order, from the flag, and the lookups of a winner stay on (harness, id)', async () => {
    const { sqlite } = await settledAndUnsettled();
    const some =
      "FROM conv c INDEXED BY conv_by_last_kind WHERE c.ok = 1 AND c.harness = 'codex' AND c.kind IN ('computer') AND (c.win = 1 OR NOT EXISTS (SELECT 1 FROM conv d WHERE d.harness = c.harness AND d.id = c.id AND d.ok = 1 AND d.rowid <> c.rowid AND d.kind IN ('computer') AND (d.last_at > c.last_at OR (d.last_at = c.last_at AND d.rowid < c.rowid))))";
    const page = plan(sqlite, `SELECT c.* ${some} ORDER BY c.last_at DESC, c.rowid LIMIT 51`);
    expect(page).toContain('conv_by_last_kind');
    // Nothing is sorted but the rows tied in time (the last term), never every row of the kinds.
    expect(page).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
    // Each row that loses among all kinds looks its copies up by (id, harness); the new index must never be the pick for that.
    expect(page).toContain('SEARCH d USING INDEX conv_by_id_harness');
    expect(plan(sqlite, `SELECT count(*) AS n ${some}`)).toContain('conv_by_last_kind');
    // Settling the winners seeks its copies the same way: a scan per row would be quadratic.
    expect(
      plan(
        sqlite,
        `UPDATE conv SET win = 1 - win WHERE win IS NOT (CASE WHEN ok = 1 AND NOT EXISTS (SELECT 1 FROM conv d WHERE d.harness = conv.harness AND d.id = conv.id
           AND d.ok = 1 AND d.rowid <> conv.rowid AND (d.last_at > conv.last_at OR (d.last_at = conv.last_at AND d.rowid < conv.rowid))) THEN 1 ELSE 0 END)`,
      ),
    ).toContain('conv_by_id_harness');
  });

  test('an index built before this one existed gains it on the next open', async () => {
    const { sqlite } = await settledAndUnsettled();
    sqlite.run('DROP INDEX conv_by_last_kind');
    const reopened = indexOver([], sqlite).index;
    expect(reopened.query({ kinds: ['pool'], limit: 5 }).conversations).toHaveLength(5);
    expect(
      sqlite.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'conv_by_last_kind'",
      ),
    ).toHaveLength(1);
  });
});

describe('the list routes', () => {
  const call = (query: Record<string, string>, headers: Record<string, string> = {}) =>
    ({
      request: {
        query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
        headers: new Map(Object.entries(headers)),
        text: async () => '',
      } as unknown as ApiRequest,
      params: new Map(),
    }) as never;
  const failure = async (promise: Promise<unknown>) =>
    await promise.then(
      () => undefined,
      (error: unknown) => error as { status: number; code?: string },
    );

  test('an answer carries a tag, the same tag answers 304 with no body, and a change answers 200 again', async () => {
    const { sources, owner } = store(60);
    const { index } = indexOver(sources);
    await index.refresh();
    const routes = linkRoutes(serviceOver(index));
    for (const route of ['GET /v1/links/conversations', 'GET /v1/links/history'] as const) {
      const first = await routes[route](call({}));
      const tag = first.headers.get('etag');
      expect(first.status).toBe(200);
      expect(tag).toBeDefined();
      const held = await routes[route](call({}, { 'if-none-match': tag ?? '' }));
      expect(held).toMatchObject({ status: 304, body: '' });
    }
    const tag = (await routes['GET /v1/links/conversations'](call({}))).headers.get('etag') ?? '';
    owner.set(pathOf(59), talk(59, 'changed'));
    await index.refresh();
    expect((await routes['GET /v1/links/conversations'](call({}, { 'if-none-match': tag }))).status).toBe(200);
  });

  test('a limit over 200, a stranger’s cursor and a history query it does not know are 400', async () => {
    const { sources } = store(5);
    const { index } = indexOver(sources);
    await index.refresh();
    const routes = linkRoutes(serviceOver(index));
    expect(await failure(routes['GET /v1/links/conversations'](call({ limit: '201' })))).toMatchObject({
      status: 400,
      code: 'invalid_query',
    });
    expect(await failure(routes['GET /v1/links/conversations'](call({ cursor: 'not-ours' })))).toMatchObject({
      status: 400,
      code: 'invalid_cursor',
    });
    expect(await failure(routes['GET /v1/links/history'](call({ cursor: 'AAAA' })))).toMatchObject({ status: 400 });
    expect(await failure(routes['GET /v1/links/history'](call({ limit: '0' })))).toMatchObject({
      status: 400,
      code: 'invalid_query',
    });
  });
});
