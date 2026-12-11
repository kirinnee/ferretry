import { afterAll, expect, test } from 'bun:test';
import { parseFindQuery, type AskFindQuery } from '../../../../contract/v2/index.ts';
import {
  planBoard,
  planDismissers,
  planByIds,
  planFeed,
  planFind,
  planSearchWindow,
  planVersion,
} from '../../../../daemon/lib/store/queries.ts';
import { CHILD_SQL } from '../../../../daemon/lib/store/queries.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

/** What the planner says it will do for `sql`: one line per step. */
const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
  const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
  return answered.value.map(row => row.detail);
};

/** A full table scan reads every row of a table: that is what "no SCAN" forbids (a scan of a sub-select's own rows is its LIMIT's business). */
const scans = (plan: readonly string[]): string[] =>
  plan.filter(
    line => /^SCAN (?!\(subquery|.*subquery)/u.test(line) && !/^SCAN [a-z_]+ USING (COVERING )?INDEX/u.test(line),
  );

const QUERIES: readonly [string, AskFindQuery][] = [
  ['default (open, newest first)', {}],
  ['state closed', { state: ['dismissed'] }],
  ['several states by time', { state: ['open', 'answered'], sort: 'at' }],
  ['by urgency', { sort: '-urgency' }],
  ['a cursor, newest first', { cursor: undefined, limit: 3 }],
  ['type filter', { type: ['yesno', 'permission'] }],
  ['a ferret', { in: 'ferret:s1' }],
  ['a task', { in: 'task:F12' }],
  ['a loop', { in: 'loop:L3' }],
  ['machine-own', { in: 'machine-own' }],
  ['me', { in: 'me' }],
  ['machine', { in: 'machine' }],
  ['a raise key', { key: 'gate:F9:1', state: ['open', 'answered', 'dismissed'] }],
  ['a reference', { search: '^A12' }],
  ['words', { search: 'signing' }],
];

for (const [name, query] of QUERIES)
  test(`find: ${name} names an index and scans no table`, async () => {
    let parsed = parseFindQuery(query);
    if (name.startsWith('a cursor')) {
      await rig
        .service()
        .raise('plugin-a', { kind: 'yesno', title: 't', why: 'w', raisedBy: 'daemon' }, { requestId: 'seed' });
      await rig
        .service()
        .raise('plugin-a', { kind: 'yesno', title: 't2', why: 'w', raisedBy: 'daemon' }, { requestId: 'seed2' });
      const first = await rig.service().find('plugin-a', { limit: 1 });
      parsed = parseFindQuery({ limit: 1, cursor: first.next as string });
    }
    const plan = planFind(parsed, 'plugin-a', '2030-01-01T00:00:00.000Z');
    const lines = await planOf(plan.sql, plan.params);
    expect(lines.length).toBeGreaterThan(0);
    if (process.env.EXPLAIN_SHOW) console.log(name, lines);
    expect(scans(lines)).toEqual([]);
  });

test('the word-search window count, the id lookup, the feed and every child page use an index', async () => {
  const parsed = parseFindQuery({ search: 'words' });
  const window = planSearchWindow(parsed, 'plugin-a', '2030-01-01T00:00:00.000Z');
  const shapes = [
    window,
    planByIds([1, 2, 3]),
    planFeed('plugin-a', 0, {}, 51),
    planFeed('plugin-a', 3, { ask: 1, raiseKey: 'k', about: { kind: 'task', ref: 'F1' } }, 51),
    planFeed('plugin-a', 0, { about: { kind: 'machine', ref: null } }, 51),
    // A ferret's board (A1b-1): its open asks, and its closed ones newest first; and one kept version.
    planBoard('s1', 'open', 500),
    planBoard('s1', 'answered', 50),
    planBoard('s1', 'dismissed', 50),
    planDismissers([1, 2, 3]),
    planVersion(1, 1),
    ...Object.values(CHILD_SQL).map(sql => ({ sql, params: [1, 10, 0] })),
    { sql: 'SELECT * FROM asks WHERE id = ? LIMIT 1', params: [1] },
    {
      sql: 'SELECT a.* FROM raise_keys k JOIN asks a ON a.id = k.ask_id WHERE k.raiser = ? AND k.raise_key = ? LIMIT 1',
      params: ['x', 'y'],
    },
    {
      sql: "SELECT id FROM asks WHERE state = 'open' AND snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY id LIMIT 500",
      params: ['x'],
    },
    { sql: 'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1', params: ['x', 'y'] },
  ];
  for (const shape of shapes) expect(scans(await planOf(shape.sql, shape.params))).toEqual([]);
});

test('M4: a board read cuts by state INSIDE each arm, so the closed history is never walked', async () => {
  for (const state of ['open', 'answered', 'dismissed'] as const) {
    const plan = planBoard('s1', state, 50);
    const lines = (await planOf(plan.sql, plan.params)).join('\n');
    expect(scans(await planOf(plan.sql, plan.params))).toEqual([]);
    // Both arms use their index through the state column (not just the ferret), and each is cut by its own LIMIT.
    expect(lines).toContain('asks_ferret (from_ferret=? AND state=?)');
    expect(lines).toContain('asks_about (about_kind=? AND about_ref=? AND state=?)');
  }
});

test('the cap on open asks per ferret counts through asks_ferret', async () => {
  const lines = await planOf("SELECT count(*) FROM asks WHERE from_ferret = ? AND state = 'open'", ['s1']);
  expect(lines.join('\n')).toContain('asks_ferret');
  expect(scans(lines)).toEqual([]);
});
