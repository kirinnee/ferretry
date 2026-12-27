import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import asks from '@ferretry/core-asks/daemon';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { Admission, ApiRequest } from '@ferretry/kernel/contract';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import topics from '../../daemon/index.ts';

/**
 * The Topics switch over the REAL halves of Asks and Topics: their manifests, the kernel's hook table and the stored file. A stand-in for the switch
 * hid once that Asks had not declared the hook: every question threw, so off refused nothing and the owner's "own" counted for no ferret.
 */
const LEAD = 'lead-1' as FerretId;
const OTHER = 'lead-2' as FerretId;
const SWITCH = `/v1/ferrets/${LEAD}/topics-mode`;
const topicOf = (title: string) => ({
  topic: { title, premise: 'The owner asked how it goes on.', context: '', tabs: [] },
});

/** Who calls, as the real Gate says it (a ferret's own token, else the owner at the machine): the routes read it from there and nowhere else. */
const CALLER = 'x-test-ferret';
const gate = {
  admit: (request: ApiRequest) => {
    const by = request.headers.get(CALLER);
    return by === null
      ? { outcome: 'admitted', standing: ownerStanding(), actor: 'owner-tools' }
      : { outcome: 'admitted', standing: ferretStanding(by as FerretId), actor: 'ferret' };
  },
  readmit: () => true,
  inventory: (_request: unknown, entries: unknown) => entries,
} as unknown as Admission;

let host: TestHost;
beforeAll(async () => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: LEAD });
  ferrets.add({ id: OTHER });
  host = await testHost({ plugins: [asks, topics], gate, fakes: { gate: new FakeGate(), ferrets }, everyDirectory: true });
});
afterAll(async () => await host.stop());

/** Every write names its request, as the app and `fy` do. */
const write = (by?: FerretId) => ({
  headers: { 'x-fy-request-id': crypto.randomUUID(), ...(by === undefined ? {} : { [CALLER]: by }) },
});
const press = async (enabled: boolean, by?: FerretId) =>
  await host.request('PATCH', SWITCH, { ...write(by), body: { enabled } });
const newTopic = async (title: string, by: FerretId = LEAD) =>
  await host.request('POST', '/v1/topics', { ...write(by), body: topicOf(title) });

describe('one ferret\u2019s Topics switch, through the real Asks', () => {
  test('off: its new topic is refused, another ferret\u2019s is made; on again: it is made', async () => {
    expect((await press(false)).status).toBe(200);
    const refused = await newTopic('Paint the shed');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('topics_off');
    expect((await newTopic('Mend the roof', OTHER)).status).toBe(200);
    expect((await press(true)).status).toBe(200);
    expect((await newTopic('Paint the shed')).status).toBe(200);
  });

  test('the owner\u2019s "own" holds while it is on, reads as "ask" while it is off, and holds again after', async () => {
    const made = await newTopic('Water the orchard');
    expect(made.status).toBe(200);
    const topic = made.json<{ id: string }>().id as never;
    const port = host.provided(AsksPortV2, 'asks');
    const asked = await port.raise(
      {
        kind: 'choice',
        title: 'How it runs',
        why: 'Choose',
        raisedBy: 'daemon',
        options: [{ label: 'Keep going on its own' }, { label: 'Ask me every time' }],
      },
      { requestId: 'own-raise', raiseKey: `board.autonomy:${String(topic)}` },
    );
    await port.answer(
      asked,
      { effect: 'choose', choice: 'Keep going on its own' },
      { requestId: 'own-answer', by: 'host' },
    );
    const answerId = (await port.answers({ ask: asked })).rows[0]?.answerId ?? '';
    await port.setTopicAutonomy?.(topic, 'own', { answerId }, { requestId: 'own-apply' });

    const word = async () => [(await port.topicFields?.(topic))?.autonomy, await port.topicsOnFor?.(LEAD)];
    expect(await word()).toEqual(['own', true]);
    await press(false);
    expect(await word()).toEqual(['ask', false]);
    // A ferret cannot give itself the right back.
    expect((await press(true, LEAD)).status).toBe(403);
    expect(await word()).toEqual(['ask', false]);
    await press(true);
    expect(await word()).toEqual(['own', true]);
  });
});
