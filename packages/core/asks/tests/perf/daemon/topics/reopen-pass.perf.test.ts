import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import type { AskId, ItemDocument } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { joinedByAnOlderBuild } from '../../../support/daemon/joined-by-an-older-build.ts';

/**
 * ONE LOOK OF THE PASS THAT OPENS WHAT IS JOINED BETWEEN FERRETS, beside 500 joined items that all stay (a lead and its helper: nothing of them opens), on a
 * real `asks.sqlite`: the whole look within one second. The correctness half is in `tests/unit/daemon/topics/reopen-pass.test.ts`.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/core/asks/tests/perf/daemon/topics/reopen-pass.perf.test.ts
 */
const MARKS = 500;
const BUDGET_MS = 1_000;
const START = Date.UTC(2026, 11, 30, 9, 0, 0);
setDefaultTimeout(300_000);

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
const clock = { now: () => new Date(START + tick * 1000).toISOString() };
const facts: Record<string, { project: string; parent?: string }> = {
  lead: { project: 'garden' },
  helper: { project: 'garden', parent: 'lead' },
};
const topicBy = new Map<string, AskId>();

beforeAll(async () => {
  rig = await asksRig({ now: () => clock.now() });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => facts[ferret]?.parent === lead,
    nameOf: async ferret => `Name-${ferret}`,
    ferretFacts: async ferret => (facts[ferret] === undefined ? undefined : { ended: false, ...facts[ferret] }),
    projectOf: async ferret => facts[ferret]?.project,
    tell: async () => undefined,
  });
});
afterAll(async () => await rig.dispose());

const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const topicOf = async (by: string): Promise<AskId> => {
  const known = topicBy.get(by);
  if (known !== undefined) return known;
  const topic = { title: `Subject of ${by}`, premise: `About ${by}`, tabs: [] };
  const { id } = await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false });
  topicBy.set(by, id);
  return id;
};
const item = async (by: string, n: number): Promise<AskId> => {
  tick += 1;
  const doc = {
    topic: await topicOf(by),
    title: `Item ${String(n)} of ${by}`,
    type: 'choice',
    overview: [{ label: 'Context', text: `Why: ${String(n)}` }],
    now: 'Two ways stand open.\n\nPick the one you want.',
    tabs: 'not-needed',
    options: [{ label: 'North' }, { label: 'South' }],
    recommended: 'North',
    why: 'It is nearer.',
    after: 'Then it goes on.',
    links: { tasks: ['F12'], artifacts: [] },
  } as ItemDocument;
  return (await topics.createItem('asks', { item: doc }, meta(by), { near: false })).id;
};

test('one look over 500 joined items that stay takes under a second, and opens none', async () => {
  for (let each = 0; each < MARKS; each += 1) {
    const [mine, theirs] = [await item('helper', each), await item('lead', each)];
    tick += 1;
    await joinedByAnOlderBuild(topics, rig.store(), { mine, theirs, by: 'lead', byName: 'Name-lead', stands: false });
    // Room for the next one: a ferret may have only so many open at once.
    await rig.store().commit({
      request: { caller: 'perf', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE id = ?", params: [Number(theirs.slice(1))] }],
      changes: [],
    });
  }
  const started = performance.now();
  const opened = await topics.reopenPass();
  const took = performance.now() - started;
  console.log(`reopen-pass: one look over ${String(MARKS)} marks that stay took ${took.toFixed(0)} ms`);
  expect(opened).toBe(0);
  expect(took).toBeLessThan(BUDGET_MS);
});
