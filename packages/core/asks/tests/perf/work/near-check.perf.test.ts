import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { callProblems, describeCalls } from '@ferretry/std/testing/gaps';
import { nearItems, nearRefusal } from '../../../daemon/lib/near.ts';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import type { TopicsContext } from '../../../daemon/lib/topics/context.ts';
import { neighbourTopics } from '../../../daemon/lib/topics/neighbours.ts';
import { openBeside } from '../../../daemon/lib/topics/open-beside.ts';
import { othersTopics } from '../../../daemon/lib/topics/topic-writes.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../../unit/daemon/routes/support.ts';

/**
 * THE LOOK BEFORE A NEW TOPIC OR ITEM IS MADE, beside 3,000 topics and 3,000 items of 40 ferrets, half of them open: the reads on the real
 * worker and the judge, p90 within 20 ms.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/work/near-check.perf.test.ts
 */
const EACH = 3_000;
const BUDGET_MS = 20;
const WARMUP = 20;
const CALLS = 100;
const LEAD = 'f-1';
const NOW = '2026-12-28T20:00:00.000Z';
setDefaultTimeout(120_000);

let rig: AsksRig;
let topics: TopicsService;
let ctx: TopicsContext;
let topic = '';

/** The row once more, `EACH` times: other words, one of 40 ferrets, every second one answered. */
const copies = async (table: string, key: string, id: number, from: number, over: Record<string, string>) => {
  const read = await rig.db().read<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`);
  if (!read.ok) throw new Error('the columns were not read');
  const names = read.value.map(row => row.name);
  const values = names.map(name => (name === key ? `${String(from)} + n.i` : (over[name] ?? `r.${name}`)));
  const done = await rig.db().mutate({
    request: { caller: 'perf', requestId: `${table}-${String(from)}`, digest: 'x', result: '{}' },
    statements: [
      {
        sql: `INSERT INTO ${table} (${names.join(', ')})
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(EACH)})
  SELECT ${values.join(', ')} FROM ${table} r, n WHERE r.${key} = ${String(id)}`,
        params: [],
      },
    ],
  });
  if (!done.ok) throw new Error(JSON.stringify(done.error));
};

let own = '';

beforeAll(async () => {
  rig = await asksRig({ now: () => NOW });
  const deps: TopicsContext['deps'] = {
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => undefined },
    mask: async texts => texts,
    ferretFacts: async () => ({ ended: false, project: 'orchard' }),
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  };
  ctx = { deps } as TopicsContext;
  topics = new TopicsService(deps);
  const call = routeDispatcher(topicRoutes(topics, undefined, false));
  const item = { title: 'Fence', type: 'got-it', now: 'n', tabs: 'not-needed', after: 'Nothing.', newTopic: 'Garden' };
  const made = await call({
    method: 'POST',
    path: '/v1/agendas',
    headers: agentIn(LEAD),
    body: JSON.stringify({
      item: { ...item, overview: [{ label: 'Context', text: 'The fence of the garden.' }] },
      newItem: { reason: 'fixture' },
    }),
  });
  const first = jsonBody(made) as { id: string; topic: string };
  topic = first.topic;
  own = first.id;
  const words = `'Fence ' || (n.i % 97) || 'a garden ' || (n.i % 13) || 'b word' || n.i`;
  const over = {
    title: words,
    why: `'Which wood do we buy for the posts of number ' || n.i || ' and its many neighbours in the garden?'`,
    raiser: `'f-' || (n.i % 40)`,
    from_ferret: `'f-' || (n.i % 40)`,
    state: `CASE WHEN n.i % 2 = 0 THEN 'answered' ELSE 'open' END`,
  };
  for (const [ref, from] of [
    [topic, 10_000],
    [first.id, 20_000],
  ] as const) {
    await copies('asks', 'id', Number(ref.slice(1)), from, over);
    await copies('ask_objects', 'ask_id', Number(ref.slice(1)), from, {});
  }
});
afterAll(async () => await rig.dispose());

const looks: readonly (readonly [string, () => Promise<number>])[] = [
  ['a new topic', async () => refusal(await topics.nearTopics(LEAD), undefined)],
  ['a new item on a topic', async () => refusal(await topics.nearOpen(LEAD, topic as never), topic)],
  ['a new item on no topic', async () => refusal(await topics.nearOpen(LEAD, undefined), undefined)],
  [
    'the line that names the others',
    async () => (await neighbourTopics(ctx, LEAD, await othersTopics(ctx, LEAD))).count,
  ],
  [
    'the list of what else is open',
    async () =>
      (
        await openBeside(ctx, LEAD, {
          id: own,
          title: 'New wood for the garden fence',
          type: 'got-it',
          overview: [{ text: 'The boards are rotten.' }],
          now: '> Which wood do we buy for the fence, and what does it cost?\n\nI ask two shops.',
        })
      )?.count ?? 0,
  ],
];
const refusal = (open: Awaited<ReturnType<TopicsService['nearOpen']>>, card: string | undefined): number => {
  const made = { title: 'New wood for the garden fence', ask: 'The boards are rotten.', from: LEAD, card };
  nearRefusal(
    nearItems(made, open),
    each => each.id,
    () => 'item',
  );
  return open.length;
};

for (const [name, look] of looks)
  test(`the look before ${name} takes p90 <= ${String(BUDGET_MS)} ms`, async () => {
    const took: number[] = [];
    let compared = 0;
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const at = performance.now();
      compared = await look();
      if (n >= WARMUP) took.push(performance.now() - at);
    }
    console.log(
      `GATE ${name}, ${String(compared)} compared: ${describeCalls(took, BUDGET_MS)} (budget ${String(BUDGET_MS)} ms)`,
    );
    expect(compared).toBeGreaterThanOrEqual(50);
    expect(callProblems(took, BUDGET_MS)).toEqual([]);
  });
