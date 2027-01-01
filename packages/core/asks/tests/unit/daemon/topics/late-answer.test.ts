/** An answer that comes a moment after the raiser took its question back, over the real store: the raiser may take it, or ask the same again for it. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { ApplyingAnswer, AskId, AskSourceV2 } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
const now = (): Instant => '2026-12-30T12:00:00.000Z' as Instant;
beforeEach(async () => {
  rig = await asksRig({ now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
});
afterEach(async () => await rig.dispose());

const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });
const plan = async (key = 'shop.plan:v1'): Promise<AskId> =>
  await topics.raiseAgenda(
    'shop',
    {
      agenda: {
        title: 'Approve the plan',
        premise: 'The search starts after three letters.',
        context: '',
        whereWeAre: 'Nothing is built yet.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'approve', label: 'Approve' },
                { id: 'change', label: 'Change it' },
              ],
              recommended: 'approve',
              why: 'Approve only if it is what you want.',
            },
            after: 'Work starts.',
          },
        ],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: key },
  );
const listen = (late?: AskSourceV2['late']): ApplyingAnswer[] => {
  const heard: ApplyingAnswer[] = [];
  rig
    .service()
    .view('shop')
    .registerSource({
      apply: async answer => {
        heard.push(answer);
        return 'applied';
      },
      ...(late === undefined ? {} : { late }),
    });
  return heard;
};
const press = async (id: AskId, by = 'device:phone') => {
  const read = await topics.readAgenda(id, { existing: false });
  const etag = read?.etag as string;
  return async () =>
    await topics
      .answerAgenda(
        'asks',
        id,
        { etag, reply: { type: 'choice', choice: 'change', text: 'smaller' } } as never,
        meta(by),
      )
      .then(
        () => 'taken',
        (error: unknown) => (error as { code?: string }).code,
      );
};
const close = async (id: AskId, reason: 'withdrawn' | 'superseded') =>
  await rig.service().close('shop', id, { reason }, { requestId: crypto.randomUUID() });
const state = async (id: AskId) => (await rig.service().show(id))?.state;

test('a yes that says what came of it answers the round, like the plain one', async () => {
  rig
    .service()
    .view('shop')
    .registerSource({ apply: async () => ({ did: 'Started: Wren' }) });
  const id = await plan();
  expect(await (await press(id))()).toBe('taken');
  expect(await state(id)).toBe('answered');
});

test('the raiser takes it: it counts, the question stays closed, and it hears what was pressed and written', async () => {
  const late: ApplyingAnswer[] = [];
  listen(async answer => {
    late.push(answer);
    return 'applied';
  });
  const id = await plan();
  const pressed = await press(id);
  await close(id, 'withdrawn');
  expect(await pressed()).toBe('taken');
  expect(late).toMatchObject([
    { ask: id, by: 'device:phone', raiseKey: 'shop.plan:v1', answer: { choice: 'change', text: 'smaller' } },
  ]);
  expect(await state(id)).not.toBe('open');
});

test('the raiser asks the same again: the answer goes to that question and is recorded there', async () => {
  let again: AskId | undefined;
  const heard = listen(async () => {
    again = await plan('shop.plan:v1:again');
    return { ask: again };
  });
  const id = await plan();
  const pressed = await press(id);
  await close(id, 'withdrawn');
  expect(await pressed()).toBe('taken');
  expect(await state(again as AskId)).toBe('answered');
  expect(heard).toMatchObject([{ ask: again, answer: { choice: 'change', text: 'smaller' } }]);
});

test('closed stays closed: another reason, a raiser that does not take it or says nothing, one that is closed again, and any hand but the owner’s', async () => {
  const closed = await plan('shop.plan:v9');
  await close(closed, 'withdrawn');
  let asked = 0;
  const answers = [
    async () => undefined,
    async () => ({ ask: closed }),
    undefined,
    async () => {
      asked += 1;
      return 'applied' as const;
    },
  ];
  for (const [at, late] of answers.entries()) {
    listen(late);
    const id = await plan(`shop.plan:v${String(at)}`);
    const pressed = await press(id);
    // The last one would take it, but its question was replaced, not taken back.
    await close(id, at === 3 ? 'superseded' : 'withdrawn');
    expect(await pressed()).toBe('closed');
  }
  const id = await plan('shop.plan:v7');
  const pressed = await press(id, 'f-wren');
  await close(id, 'withdrawn');
  expect(await pressed()).not.toBe('taken');
  expect(asked).toBe(0);
});
