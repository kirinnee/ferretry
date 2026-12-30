import { describe, expect, test } from 'bun:test';
import { type UnreviewedItem, UnreviewedAsks } from '../../../daemon/adapters/unreviewed-asks.ts';
import { ACCEPT, LEAVE_OPEN, REVIEW_IT } from '../../../daemon/lib/work/no-review-service.ts';

/**
 * The one item the Board can raise about work, over a stand-in of Asks: what it says, how it stands, and which of its open ones close.
 */
type Asks = ConstructorParameters<typeof UnreviewedAsks>[0];
type Shown = { readonly closeReason?: string; readonly answer?: object; readonly raiseKey?: string };

const ENTRY = 'no-review:F1:v1:unseen:unread';
const item = (more: Partial<UnreviewedItem> = {}): UnreviewedItem => ({
  task: { id: 'F1', title: 'Paint the fence', owner: 'f1' } as UnreviewedItem['task'],
  topic: undefined,
  about: 'Small change done',
  premise: 'It is painted.',
  context: '- It is one fence.',
  whereWeAre: 'It is built.',
  presses: [
    { id: ACCEPT, label: 'Accept it', detail: 'It moves on.' },
    { id: LEAVE_OPEN, label: 'Leave it open', detail: 'Nothing moves.' },
  ],
  recommended: ACCEPT,
  why: 'It is small.',
  after: 'Accept moves it.',
  ...more,
});

const world = (rows: readonly { readonly id: string; readonly state: string }[] = [], shown: readonly Shown[] = []) => {
  const seen = { raised: [] as unknown[][], find: [] as unknown[], closed: [] as unknown[][] };
  const asks = {
    raiseAgenda: async (...call: unknown[]) => void seen.raised.push(call),
    find: async (query: unknown) => {
      seen.find.push(query);
      return { rows, next: null };
    },
    show: async (id: string) => shown[rows.findIndex(row => row.id === id)],
    close: async (...call: unknown[]) => void seen.closed.push(call),
  };
  return { seen, asks: asks as unknown as Asks };
};

describe('raising the item', () => {
  test('two presses are a choice on the topic, one alone is a plain Got it with no topic', async () => {
    const w = world();
    const board = new UnreviewedAsks(w.asks);
    await board.raise(ENTRY, item({ topic: 'A7' }));
    await board.raise(ENTRY, item({ presses: [{ id: ACCEPT, label: 'Got it', detail: 'It is read.' }] }));
    const [choice, single] = w.seen.raised as [[object, object, string], [object, object, string]];
    expect(choice[0]).toMatchObject({
      agenda: {
        title: 'Small change done: Paint the fence',
        topic: 'A7',
        rounds: [{ action: { type: 'choice', recommended: ACCEPT, why: 'It is small.' }, after: 'Accept moves it.' }],
        links: { tasks: ['F1'], artifacts: [] },
      },
      urgency: 1,
    });
    expect(single[0]).toMatchObject({ agenda: { rounds: [{ action: { type: 'got-it' } }] } });
    expect(Object.keys((single[0] as { agenda: object }).agenda)).not.toContain('topic');
    // The same entry is the same request and the same key: a retry never makes a second.
    expect(choice[1]).toEqual(single[1]);
    expect(choice[1]).toMatchObject({ raiseKey: `board.${ENTRY}` });
  });

  test('a build with no agenda says so: the caller must not think the owner has it', async () => {
    const { raiseAgenda: _none, ...asks } = world().asks;
    await expect(new UnreviewedAsks(asks as Asks).raise(ENTRY, item())).rejects.toThrow('no agenda to raise it on');
  });
});

describe('how the item stands', () => {
  const stands = async (state: string, shown?: Shown) =>
    await new UnreviewedAsks(world([{ id: 'A1', state }], shown === undefined ? [] : [shown]).asks).state(ENTRY);

  test('never raised, and still open', async () => {
    const w = world();
    expect(await new UnreviewedAsks(w.asks).state(ENTRY)).toBe('none');
    // Asked for in every state: an answered one counts too.
    expect(w.seen.find).toEqual([
      { key: `board.${ENTRY}`, state: expect.arrayContaining(['open', 'answered']), limit: 1 },
    ]);
    expect(await stands('open')).toBe('open');
  });

  test('put away, left open or sent to a review: answered', async () => {
    expect(await stands('archived', { closeReason: 'dismissed' })).toBe('answered');
    expect(await stands('answered', { answer: { effect: 'dismiss' } })).toBe('answered');
    expect(await stands('answered', { answer: { effect: 'choose', choice: LEAVE_OPEN } })).toBe('answered');
    expect(await stands('answered', { answer: { effect: 'choose', choice: REVIEW_IT } })).toBe('answered');
  });

  test('accepted, or to be asked again', async () => {
    expect(await stands('answered', { answer: { effect: 'choose', choice: ACCEPT } })).toBe('accepted');
    expect(await stands('archived', { closeReason: 'withdrawn' })).toBe('again');
    expect(await stands('archived')).toBe('again');
  });
});

test('the open items under a prefix are its own, and each closes with the words', async () => {
  const w = world(
    ['A1', 'A2', 'A3'].map(id => ({ id, state: 'open' })),
    [{ raiseKey: `board.${ENTRY}` }, { raiseKey: 'board.no-review:F12:v1' }],
  );
  const open = await new UnreviewedAsks(w.asks).openUnder('no-review:F1:');
  expect(open.map(each => each.entry)).toEqual([ENTRY]);
  await open[0]?.close('It moved by itself.');
  expect(w.seen.closed).toEqual([
    ['A1', { reason: 'withdrawn', note: 'It moved by itself.' }, { requestId: 'board.unreviewed-close.A1' }],
  ]);
});
