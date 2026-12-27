import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  call = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: NOW },
        publish: { changed: () => undefined },
        activity: idle,
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const create = async (who: object, title: string, body: Record<string, unknown> = {}) =>
  await call({
    method: 'POST',
    path: '/v1/topics',
    headers: who as never,
    body: JSON.stringify({ topic: { title, premise: 'Why it exists.', tabs: [] }, ...body }),
  });

describe('a ferret’s new topic that repeats one of its own open topics', () => {
  test('is refused with the command that rewrites it; --new --reason passes', async () => {
    const first = await create(agentIn('f-near-1'), 'Release five checklist');
    expect(first.status).toBe(200);
    const id = (jsonBody(first) as { id: string }).id;
    const again = await create(agentIn('f-near-1'), 'The release five checklist');
    expect(again.status).toBe(400);
    // Named as fy takes a topic: `T12`, never the number it is kept under.
    const word = `T${id.slice(1)}`;
    expect(JSON.stringify(again.body)).toContain(`This looks like #${word} `);
    expect(JSON.stringify(again.body)).toContain(
      `fy topic show ${word} --yaml > f; edit f; fy topic put ${word} --file f`,
    );
    expect(
      (await create(agentIn('f-near-1'), 'The release five checklist', { newItem: { reason: 'for Asia' } })).status,
    ).toBe(200);
  });

  test('a different title, another ferret, and the owner are never refused', async () => {
    await create(agentIn('f-near-2'), 'Pricing page copy');
    expect((await create(agentIn('f-near-2'), 'Signing key rotation')).status).toBe(200);
    expect((await create(agentIn('f-near-3'), 'Pricing page copy')).status).toBe(200);
    expect((await create(human, 'Pricing page copy')).status).toBe(200);
  });
});
