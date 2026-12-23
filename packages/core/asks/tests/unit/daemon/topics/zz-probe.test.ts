import { expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

test('probe: newTopic item', async () => {
  const rig = await asksRig({ now: () => new Date().toISOString() });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => {} },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  let message = 'no error';
  try {
    await topics.createItem(
      'asks',
      { item: { newTopic: 'Probe', title: 'T', type: 'got-it', about: 'a', where: 'w', need: 'n', tabs: 'not-needed', after: 'd', links: { tasks: [], artifacts: [] } } } as never,
      { requestId: 'probe-1', by: 'f-lead' },
    );
  } catch (error) {
    message = `${(error as Error).constructor.name}: ${(error as Error).message}\n${(error as Error).stack}`;
  }
  console.log('PROBE>>', message);
  expect(message).toBe('no error');
  await rig.dispose();
});
