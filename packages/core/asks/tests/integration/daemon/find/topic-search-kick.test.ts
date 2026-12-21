/**
 * The probe of the E7a r14 review (Opus note 1), kept as a test: TopicsService writes never started the asks search index job, so the
 * FIRST search after a topic write was a firm miss (`partial: false`, no hit) and only a later one found it. The job is now started by the
 * write's own change publication (`AsksService.changed`), so the first search after a write finds it. Only `settled()` is awaited.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { searchAs } from '../../../support/daemon/search-as.ts';

let rig: AsksRig;
let topics: TopicsService;
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: (() => 'unavailable') as never,
  });
  rig.service().kickSearchIndex();
  await rig.service().settled();
});
afterAll(async () => await rig.dispose());
const search = async (q: string) => await searchAs(rig, 'owner-probe')({ q } as never);

test('the first search after a topic and an agenda write finds both: the write started the job', async () => {
  const t = await topics.createTopic(
    'vault',
    { topic: { title: 'Okapiwombat census', premise: 'p', context: 'c', tabs: [] }, urgency: 1 },
    { requestId: 'r14-t' },
  );
  const a = await topics.createAgenda(
    'vault',
    {
      agenda: {
        title: 'Okapiwombat count',
        topic: t.id,
        premise: 'p',
        context: '',
        whereWeAre: 'w',
        rounds: [{ action: { type: 'got-it' }, after: 'a' }],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    { requestId: 'r14-a' },
  );
  await rig.service().settled();
  const first = await search('okapiwombat');
  expect(first.partial).toBe(false);
  expect(first.hits.map(h => h.ask.id).sort()).toEqual([t.id, a.id].sort());
});

test('without the start the same first search misses (what the probe proved): a bare publication leaves the mark waiting', async () => {
  const bare = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
  });
  const t = await bare.createTopic(
    'vault',
    { topic: { title: 'Quokkazebra census', premise: 'p', context: 'c', tabs: [] }, urgency: 1 },
    { requestId: 'r14-bare' },
  );
  await rig.service().settled();
  const first = await search('quokkazebra');
  // The search itself wakes the job as a last resort and never waits for it: this answer is the index as it was.
  expect(first.hits.map(h => h.ask.id)).toEqual([]);
  await rig.service().settled();
  expect((await search('quokkazebra')).hits.map(h => h.ask.id)).toEqual([t.id]);
});
