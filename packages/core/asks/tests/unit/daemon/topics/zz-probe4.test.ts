import { expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, routeDispatcher } from '../routes/support.ts';

test('probe: the same topic title twice by the same ferret', async () => {
  const rig = await asksRig();
  const asks = new TopicsService({ store: rig.store(), asks: rig.service(), clock: { now: () => new Date().toISOString() }, publish: { changed: () => {} }, activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never });
  const call = routeDispatcher(topicRoutes(asks));
  const post = async (title: string) => await call({ method: 'POST', path: '/v1/topics', query: [], headers: agentIn('lead') as never, body: JSON.stringify({ topic: { title, premise: 'p', context: '', tabs: [] } }) });
  const a = await post('Big topic');
  const b = await post('Big topic');
  console.log('PROBE4', a.status, b.status, b.body);
  expect(true).toBe(true);
  await rig.dispose();
});
