import { afterAll, expect, test } from 'bun:test';
import { type AskFindQuery, parseFindQuery } from '../../../../contract/v2/index.ts';
import {
  planAskExists,
  planDelta,
  planItemFacts,
  planMessages,
  planRange,
  planTabChunk,
  planTabFrom,
  planVersions,
} from '../../../../daemon/find/plans.ts';
import { planTaskAsks } from '../../../../daemon/lib/chats/statements.ts';
import { planAskRow } from '../../../../daemon/lib/store/queries.ts';
import { planProgramsItems } from '../../../../daemon/lib/topics/whose-item.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());
const NOW = '2030-01-01T00:00:00.000Z';

const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
  const answered = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
  return answered.value.map(row => row.detail);
};
// Any `SCAN` of a table OR of a whole index fails: a full index walk is still a walk of every row.
const scans = (plan: readonly string[]): string[] => plan.filter(line => /^SCAN (?!\(subquery|.*subquery)/u.test(line));
const sorts = (plan: readonly string[]): string[] => plan.filter(line => /TEMP B-TREE/u.test(line));

/** Shapes that sort a small bounded set on purpose: each names why. */
const MAY_SORT = new Set([
  'ferret', // the UNION of one ferret's two id lists: at most that ferret's own asks
]);

const SHAPES: readonly [string, AskFindQuery][] = [
  ['default', {}],
  ['by time, oldest first', { sort: 'at' }],
  ['by urgency', { sort: '-urgency' }],
  ['type filter', { type: ['yesno', 'permission'] }],
  ['the Requests', { requests: 'only' }],
  ['all but the Requests', { requests: 'none' }],
  ['ferret', { in: 'ferret:s1' }],
  ['task', { in: 'task:F12' }],
  ['loop', { in: 'loop:L3' }],
  ['machine-own', { in: 'machine-own' }],
  ['me', { in: 'me' }],
  ['machine', { in: 'machine' }],
  ['raise key', { key: 'gate:F9:1' }],
  ['reference', { search: '^A12' }],
  ['words', { search: 'signing' }],
];

for (const state of ['open', 'answered', 'dismissed', 'archived'] as const)
  for (const [name, query] of SHAPES)
    for (const withCursor of [false, true]) {
      test(`${state} page · ${name}${withCursor ? ' · after a cursor' : ''}: names an index, scans nothing${MAY_SORT.has(name) ? '' : ', sorts nothing'}`, async () => {
        const parsed = parseFindQuery({ ...query, state: [state] });
        const plan = planRange(parsed, state, 'plugin-a', NOW, withCursor ? { urgency: 1, at: NOW, id: 5 } : undefined);
        const lines = await planOf(plan.sql, plan.params);
        if (process.env.EXPLAIN_SHOW) console.log(state, name, withCursor, lines);
        expect(scans(lines)).toEqual([]);
        if (!MAY_SORT.has(name)) expect(sorts(lines)).toEqual([]);
      });
    }

test('the delta, the search window, the child reads and the existence check use an index and scan nothing', async () => {
  const shapes = [
    planDelta([1, 2, 3], parseFindQuery({ in: 'ferret:s1', type: ['yesno'], key: 'k' }), 'plugin-a'),
    planDelta([1], parseFindQuery({ in: 'task:F1' }), 'plugin-a'),
    planDelta([1, 2], parseFindQuery({ in: 'me', search: 'words' }), 'plugin-a'),
    planDelta([1], parseFindQuery({ search: '^A12' }), 'plugin-a'),
    planAskExists(1),
    planTabFrom(1, -1),
    planTabChunk(1, 0, 1, 1_000),
    planMessages(1, 0, 101),
    planVersions(1, 0, 101),
    // Read every half minute, so it walks the open items alone, whatever the store holds.
    planProgramsItems,
    planTaskAsks,
    planAskRow(1),
    planItemFacts(1),
  ];
  for (const shape of shapes) {
    const lines = await planOf(shape.sql, shape.params);
    expect(scans(lines)).toEqual([]);
  }
  // A delta by id sorts only its own (at most 50) ids by the primary key: no temp b-tree on the non-ferret shapes.
  const delta = planDelta([1, 2], parseFindQuery({ in: 'task:F1' }), 'plugin-a');
  expect(sorts(await planOf(delta.sql, delta.params))).toEqual([]);
  // The messages and versions reads walk the primary key in order: no sorter. Tabs sort at most six rows by `ord`.
  expect(sorts(await planOf(planMessages(1, 0, 101).sql, planMessages(1, 0, 101).params))).toEqual([]);
  expect(sorts(await planOf(planVersions(1, 0, 101).sql, planVersions(1, 0, 101).params))).toEqual([]);
});
