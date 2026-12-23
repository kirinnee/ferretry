import { expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, routeDispatcher } from '../routes/support.ts';

test('probe: the board helper agenda body, checks on', async () => {
  const rig = await asksRig();
  const asks = new TopicsService({ store: rig.store(), asks: rig.service(), clock: { now: () => new Date().toISOString() }, publish: { changed: () => {} }, activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never });
  const call = routeDispatcher(topicRoutes(asks));
  const send = async (path: string, body: unknown) => await call({ method: 'POST', path, query: [], headers: agentIn('lead') as never, body: JSON.stringify(body) });
  const topic = JSON.parse((await send('/v1/topics', { topic: { title: 'Big topic', premise: 'p', context: '', tabs: [] } })).body).id;
  const choice = { type: 'choice', options: [{ id: 'yes', label: 'Split' }, { id: 'no', label: 'Not now' }], recommended: 'yes', why: 'The topic is too big.' };
  const agenda = { title: 'Split Big topic into Small topic', topic, premise: 'why', context: '', whereWeAre: 'waiting', rounds: [{ action: choice, after: 'The tasks move.' }], links: { tasks: ['F1'], artifacts: [] } };
  const res = await send('/v1/agendas', { agenda, urgency: 1 });
  console.log('PROBE3', res.status, res.body);
  expect(true).toBe(true);
  await rig.dispose();
});
