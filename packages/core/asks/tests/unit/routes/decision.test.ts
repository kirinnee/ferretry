import { afterEach, describe, expect, it } from 'bun:test';
import { type AgendaRaise, type AskId, TopicsLive } from '../../../contract/v2/index.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const halves: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const half of halves.splice(0)) await half.close();
});

type Action = AgendaRaise['agenda']['rounds'][number]['action'];
const PICK: Action = {
  type: 'choice',
  options: [
    { id: 'approve', label: 'Approve', detail: 'Work starts.' },
    { id: 'not-now', label: 'Not now', detail: 'Nothing happens.' },
  ],
  recommended: 'approve',
  why: 'It is what was asked.',
};

/** A plugin that raises items on its own topic (the Topics plugin is live), over the real Asks half. */
const world = async (ferretsOf: (task: string) => Promise<readonly string[]> = async () => ['f1', 'f3']) => {
  const half = await asksHalf({
    'agenda.context:board': { focusOf: async () => null, ferretsOf },
    [`${TopicsLive.name}:topics`]: { live: true },
  } as never);
  halves.push(half);
  const asks = half.asksV2For('board');
  const topic = (await asks.standingTopic?.({ key: 'shop', title: 'Shop', premise: 'The made-up shop.' })) as AskId;
  const raise = async (key: string, action: Action, tasks: string[] = ['F12'], onItemOf?: string) =>
    (await asks.raiseAgenda?.(
      {
        agenda: {
          title: `Item ${key}`,
          topic,
          premise: 'Why it waits.',
          context: '',
          whereWeAre: 'It waits.',
          rounds: [{ action, after: 'It goes on.' }],
          links: { tasks, artifacts: [] },
        },
        urgency: 1,
      },
      onItemOf === undefined
        ? { requestId: `r-${key}`, raiseKey: `board.test:${key}` }
        : { requestId: `r-${key}`, raiseKey: `board.spec:${tasks[0]}:v1`, onItemOnly: true },
      onItemOf,
    )) as AskId;
  return { asks, topic, raise };
};

describe('decisionOf: whether work waits for the owner to decide', () => {
  it('is an open choice about a task, with the ferret that works on it', async () => {
    const w = await world();
    expect(await w.asks.decisionOf?.(await w.raise('plan', PICK))).toEqual({ ferret: 'f3' });
  });

  it('is a form about a task too', async () => {
    const w = await world();
    const form: Action = { type: 'form', fields: [{ id: 'colour', label: 'Which colour?', type: 'text' }] } as never;
    expect(await w.asks.decisionOf?.(await w.raise('form', form))).toEqual({ ferret: 'f3' });
  });

  it('is not a question that is seen on an item of its ferret only: that item calls him', async () => {
    const w = await world();
    const plan = await w.raise('plan', PICK, ['F12'], 'f3');
    expect(await w.asks.readAgenda?.(plan)).toMatchObject({ state: 'open', waiting: 'owner', onItemOnly: true });
    expect(await w.asks.decisionOf?.(plan)).toBeUndefined();
  });

  it('is said with no ferret where the board cannot name one', async () => {
    const gone = await world(async () => []);
    expect(await gone.asks.decisionOf?.(await gone.raise('plan', PICK))).toEqual({});
    const broken = await world(async () => await Promise.reject(new Error('the board cannot be read')));
    expect(await broken.asks.decisionOf?.(await broken.raise('plan', PICK))).toEqual({});
  });

  it('is not a result that only wants a Got it, an item about no task, a topic, or one that is over', async () => {
    const w = await world();
    expect(await w.asks.decisionOf?.(await w.raise('result', { type: 'got-it' }))).toBeUndefined();
    expect(await w.asks.decisionOf?.(await w.raise('machine', PICK, []))).toBeUndefined();
    expect(w.topic).toBeDefined();
    expect(await w.asks.decisionOf?.(w.topic)).toBeUndefined();
    const plan = await w.raise('plan', PICK);
    await w.asks.close(plan, { reason: 'withdrawn' }, { requestId: 'close-1' });
    expect(await w.asks.decisionOf?.(plan)).toBeUndefined();
  });
});
