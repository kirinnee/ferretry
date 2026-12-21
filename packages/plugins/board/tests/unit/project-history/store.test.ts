import { describe, expect, test } from 'bun:test';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { projectHistorySql, readProjectHistory } from '../../../daemon/adapters/store/project-history.ts';
import { PROJECT_ID, created, moved, row } from './fixtures.ts';

type Page = Parameters<typeof readProjectHistory>[0];

/** A database whose `page` answers the next of `answers` and remembers what it was asked. */
const dbOf = (...answers: unknown[]) => {
  const asked: { sql: string; params: readonly unknown[] }[] = [];
  const db: Page = {
    page: (async (sql: string, params: readonly unknown[]) => {
      asked.push({ sql, params });
      return answers.shift();
    }) as never,
  };
  return { db, asked };
};
const rows = (...value: object[]) => ({ ok: true, value });
const AT = '2026-12-19T10:00:00.000Z';

/** The sentence a refusal carries: a BoardUnavailableError says the board is unreachable and keeps the cause in `detail`. */
const detailOf = async (work: Promise<unknown>): Promise<string | undefined> => {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(BoardUnavailableError);
  return (error as BoardUnavailableError).detail;
};

describe('the statements of the history', () => {
  test('with no topic, one walk of the events index in newest-first order, each task read by its key', () => {
    const { sql, params } = projectHistorySql({}, undefined, 26);
    expect(sql).toContain('INDEXED BY card_events_at CROSS JOIN tasks k ON k.id = e.card_id');
    expect(sql).toContain("e.bulk = 0 AND k.visibility = 'public' AND k.archived_at IS NULL");
    expect(sql).toContain('ORDER BY e.at DESC, e.card_id DESC, e.seq DESC LIMIT 26');
    expect(sql).not.toContain('OFFSET');
    expect(sql).not.toContain('k.project');
    expect(params).toEqual([]);
  });

  test('a project and a cursor each add their condition and their words, in the order the text asks them', () => {
    const { sql, params } = projectHistorySql({ project: PROJECT_ID }, { at: AT, task: 'F9', seq: 3 }, 6);
    expect(sql).toContain('k.project = ? AND (e.at, e.card_id, e.seq) < (?, ?, ?)');
    expect(params).toEqual([PROJECT_ID, AT, 'F9', 3]);
  });

  test('a topic walks the topic tree first (by the ask id, then down the parents) and then reads its events', () => {
    const { sql, params } = projectHistorySql({ topic: 'A12', project: PROJECT_ID }, { at: AT, task: 'F9', seq: 3 }, 6);
    expect(sql).toContain('INDEXED BY tasks_topic_ask');
    expect(sql).toContain('JOIN under ON t.parent = under.id WHERE under.n < 66');
    expect(sql).toContain('INDEXED BY card_events_core ON e.card_id = under.id AND e.bulk = 0');
    expect(sql).toContain('k.project = ? AND (e.at, e.card_id, e.seq) < (?, ?, ?)');
    expect(params).toEqual(['A12', PROJECT_ID, AT, 'F9', 3]);
  });

  test('a topic with no project and no cursor carries the ask id alone', () => {
    expect(projectHistorySql({ topic: 'A12' }, undefined, 2).params).toEqual(['A12']);
  });
});

describe('reading a page', () => {
  test('answers the entries it was asked for, each event parsed, and says nothing is older when the page was short', async () => {
    const { db, asked } = dbOf(rows(row('F2', 2, AT, moved(2, AT, 'todo', 'doing')), row('F1', 1, AT)));
    const page = await readProjectHistory(db, {}, undefined, 5);
    expect(page.more).toBe(false);
    expect(page.entries.map(each => [each.task, each.seq, each.event.type, each.title])).toEqual([
      ['F2', 2, 'moved', 'title of F2'],
      ['F1', 1, 'created', 'title of F1'],
    ]);
    // It asks for one more than the page holds, to know whether an older one waits.
    expect(asked[0]?.sql).toContain('LIMIT 6');
  });

  test('says older entries wait when the extra row came back, and does not answer it', async () => {
    const { db } = dbOf(rows(row('F3', 3, AT), row('F2', 2, AT), row('F1', 1, AT)));
    const page = await readProjectHistory(db, {}, undefined, 2);
    expect(page.more).toBe(true);
    expect(page.entries.map(each => each.task)).toEqual(['F3', 'F2']);
  });

  test('a page of nothing is empty, and a limit under one is read as one', async () => {
    const { db, asked } = dbOf(rows());
    expect(await readProjectHistory(db, {}, undefined, 0)).toEqual({ entries: [], more: false });
    expect(asked[0]?.sql).toContain('LIMIT 2');
  });

  test('a page over the size cap is halved and read again, down to one entry', async () => {
    const tooLarge = { ok: false, error: { kind: 'too-large', bytes: 300_000, cap: 262_144 } };
    const { db, asked } = dbOf(tooLarge, tooLarge, rows(row('F1', 1, AT)));
    const page = await readProjectHistory(db, {}, undefined, 4);
    expect(asked.map(call => call.sql.match(/LIMIT (\d+)/u)?.[1])).toEqual(['5', '3', '2']);
    expect(page.entries).toHaveLength(1);
    expect(page.more).toBe(false);
  });

  test('a single entry that is still too large is the board’s own refusal, in words', async () => {
    const tooLarge = { ok: false, error: { kind: 'too-large', bytes: 300_000, cap: 262_144 } };
    const { db, asked } = dbOf(tooLarge, tooLarge);
    expect(await detailOf(readProjectHistory(db, {}, undefined, 1))).toContain('over the 262144 cap');
    expect(asked).toHaveLength(1);
  });

  test('any other failure of the database is refused by its own sentence', async () => {
    const { db } = dbOf({ ok: false, error: { kind: 'busy' } });
    expect(await detailOf(readProjectHistory(db, {}, undefined, 5))).toBe('the board database is busy');
  });

  test('an event that is not JSON, or that this build cannot read, is named, never skipped', async () => {
    const broken = { ...row('F1', 7, AT), data: '{not json' };
    expect(await detailOf(readProjectHistory(dbOf(rows(broken)).db, {}, undefined, 5))).toBe(
      'event 7 of F1 does not parse',
    );
    const unknown = row('F4', 2, AT, { ...created(2, AT), type: 'teleported' });
    expect(await detailOf(readProjectHistory(dbOf(rows(unknown)).db, {}, undefined, 5))).toBe(
      'event 2 of F4 does not parse',
    );
  });
});
