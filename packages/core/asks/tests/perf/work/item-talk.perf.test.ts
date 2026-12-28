import { afterAll, expect, test } from 'bun:test';
import { MAX_KEPT_ANSWERS } from '../../../contract/v2/index.ts';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../../unit/daemon/routes/support.ts';

/**
 * THE TALK OF AN ITEM (History): its number is counted each time the item is opened, and the talk is read when History is opened. Two of the largest: as many
 * versions as are kept by their words, and 60 rounds whose answered versions are kept whole with 160 KB of tabs each.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/work/item-talk.perf.test.ts
 */
const OPEN_MS = 500;
const TALK_MS = 1_500;
const TIMES = 20;
const LEAD = 'f-lead';
const NOW = '2026-12-28T20:00:00.000Z';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});

const world = async () => {
  const rig = await asksRig({ now: () => NOW });
  rigs.push(rig);
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => undefined },
    mask: async texts => texts,
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  const call = routeDispatcher(topicRoutes(topics, undefined, false));
  const made = await call({
    method: 'POST',
    path: '/v1/agendas',
    headers: agentIn(LEAD),
    body: JSON.stringify({
      item: {
        newTopic: 'Museum',
        title: 'The bus to the museum',
        type: 'got-it',
        overview: [{ label: 'You wanted', text: 'The way to the museum' }],
        now: 'Answer 0.',
        tabs: 'not-needed',
        after: 'Nothing more.',
      },
      newItem: { reason: 'fixture' },
    }),
  });
  const { id } = jsonBody(made) as { id: string };
  const number = Number(id.slice(1));
  let step = 0;
  const write = async (sql: string, params: readonly (string | number)[]): Promise<void> => {
    step += 1;
    const done = await rig.db().mutate({
      request: { caller: 'perf', requestId: `${id}-${String(step)}`, digest: 'x', result: '{}' },
      statements: [{ sql, params: [...params] }],
    });
    if (!done.ok) throw done.error;
  };
  const read = async (path: string) => jsonBody(await call({ method: 'GET', path, query: [], headers: human }));
  const p90 = async (path: string): Promise<number> => {
    const took: number[] = [];
    for (let n = 0; n < TIMES; n += 1) {
      const at = performance.now();
      await read(path);
      took.push(performance.now() - at);
    }
    return took.sort((a, b) => a - b)[Math.floor(TIMES * 0.9)] as number;
  };
  return { id, number, write, read, p90 };
};

const measured = async (label: string, { id, p90 }: Awaited<ReturnType<typeof world>>) => {
  const [open, talk] = [await p90(`/v1/agendas/${id}`), await p90(`/v1/agendas/${id}/talk`)];
  console.log(`${label}: opening the item p90 ${open.toFixed(1)} ms, reading its talk p90 ${talk.toFixed(1)} ms`);
  expect(open).toBeLessThan(OPEN_MS);
  expect(talk).toBeLessThan(TALK_MS);
};

test('as many versions as are kept by their words', async () => {
  const w = await world();
  for (let v = 2; v <= MAX_KEPT_ANSWERS; v += 1)
    await w.write(
      `INSERT INTO ask_versions (ask_id, v, at, summary, content_json)
       SELECT ask_id, ?, at, summary, json_set(content_json, '$.document.whereWeAre', ?) FROM ask_versions WHERE ask_id = ? AND v = 1`,
      [v, `Answer ${String(v)}. ${'word '.repeat(200)}`, w.number],
    );
  await w.write('UPDATE asks SET version = ? WHERE id = ?', [MAX_KEPT_ANSWERS, w.number]);
  expect(((await w.read(`/v1/agendas/${w.id}`)) as { talk?: number }).talk).toBe(MAX_KEPT_ANSWERS);
  await measured(`${String(MAX_KEPT_ANSWERS)} versions`, w);
});

test('60 rounds whose versions stand whole, 160 KB each', async () => {
  const w = await world();
  const round = JSON.stringify({ action: { type: 'got-it' }, after: 'So.' });
  for (let v = 2; v <= 61; v += 1)
    await w.write(
      `INSERT INTO ask_versions (ask_id, v, at, summary, content_json)
       SELECT ask_id, ?, at, summary, json_set(content_json, '$.document.whereWeAre', ?, '$.document.rounds', json(?), '$.context', ?)
       FROM ask_versions WHERE ask_id = ? AND v = 1`,
      [
        v,
        `Answer ${String(v)}.`,
        `[${Array.from({ length: v }, () => round).join(',')}]`,
        'y'.repeat(160_000),
        w.number,
      ],
    );
  await w.write('UPDATE asks SET version = 61 WHERE id = ?', [w.number]);
  await measured('60 whole versions of 160 KB', w);
});
