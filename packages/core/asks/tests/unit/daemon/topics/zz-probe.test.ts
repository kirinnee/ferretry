import { expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

test('probe: strict newTopic repeat', async () => {
  const rig = await asksRig({ now: () => new Date().toISOString() });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => {} },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  const made = await topics.createTopic('asks', { topic: { title: 'Lonely shed topic', premise: 'Lonely.', context: '', tabs: [] }, urgency: 1 } as never, { requestId: 'something-else', by: 'f-lead' });
  let message = 'no error';
  try {
    console.log('PROBE near', JSON.stringify(await topics.nearTopics('f-lead')));
    console.log('PROBE has', await topics.hasAgendas(made.id));
    await topics.createItem(
      'asks',
      { item: { newTopic: 'Lonely shed topic', title: 'T', type: 'got-it', about: 'a', where: 'w', need: 'n', tabs: 'not-needed', after: 'd', links: { tasks: [], artifacts: [] } } } as never,
      { requestId: 'a-new-request', by: 'f-lead' },
      { near: true },
    );
  } catch (error) {
    message = `${(error as Error).constructor.name}: ${(error as Error).message}\n${(error as Error).stack}`;
  }
  console.log('PROBE>>', message);
  expect(true).toBe(true);
  await rig.dispose();
});
