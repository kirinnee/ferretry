/**
 * AFTER A REPLY AN ITEM IS WITH ITS FERRET, over the real store: on no list of what waits for the owner, `awaiting` until the reply arrived, `working` after,
 * and back with them only when its ferret puts something new there that needs them. One row for each way an answered item once came back by itself.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import {
  AgendaMoreSchema,
  AskFerretGoneError,
  AskFerretStoppedError,
  AskNotTypedError,
  type AskId,
  type AskRow,
  MORE_LIMIT,
} from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { AsksService } from '../../../../daemon/lib/service.ts';
import { FOR_GOOD } from '../../../../daemon/lib/stopped.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
const PHONE = 'device:phone';
const MINUTE = 60_000;
const DAY = 86_400_000;
let rig: AsksRig;
let topics: TopicsService;
let clock = 0;
const now = (): Instant => new Date(clock).toISOString() as Instant;
const later = (ms = MINUTE): void => {
  clock += ms;
};
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
  rig = await asksRig({ now, nowMs: () => clock });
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

const COLOUR = {
  title: 'Which colour for the garden gate?',
  type: 'choice',
  overview: [{ label: 'You wanted', text: 'A new coat of paint on the garden gate' }],
  where: 'Both tins are here.',
  need: 'Pick a colour for the garden gate, so that I can start.',
  tabs: 'not-needed',
  options: [{ label: 'Green' }, { label: 'White' }],
  recommended: 'Green',
  why: 'It is the old colour.',
  after: 'I paint it.',
} as const;
const LIST = {
  title: 'Two things at the gate',
  type: 'todo',
  where: 'The gate is ready.',
  need: 'Do both steps.',
  tabs: 'not-needed',
  steps: [
    { id: 'key', text: 'Give me the key', detail: 'To the shed.' },
    { id: 'dog', text: 'Keep the dog inside', detail: 'For one day.' },
  ],
  after: 'I start.',
} as const;
const TOLD = {
  title: 'The fence is mended',
  type: 'got-it',
  where: 'Three boards were loose.',
  need: 'Read it.',
  tabs: 'not-needed',
  after: 'Nothing more.',
} as const;
const file = (base: object, over: object = {}) => itemFile({ ...base, ...over } as never);
const make = async (base: object, over: object = {}): Promise<AskId> =>
  (await topics.createItem('asks', { item: file(base, over) } as never, meta(WREN), { topicsOff: true })).id;
const read = async (id: AskId) => await topics.readAgenda(id, { existing: true });
const put = async (id: AskId, base: object, over: object = {}) =>
  await topics.replaceItem('asks', id, { etag: (await read(id))?.etag, item: file(base, over) } as never, meta(WREN), {
    ferret: true,
  });
const answer = async (id: AskId, reply: object) =>
  await topics.answerAgenda('asks', id, { etag: (await read(id))?.etag, reply } as never, meta(PHONE));
const press = async (id: AskId, choice: string) => await answer(id, { type: 'choice', choice });
/** Words on an item that still waits for a press. */
const write = async (id: AskId, words: string, requestId: string = crypto.randomUUID()) =>
  await topics.addWords('asks', id, words, { requestId, by: PHONE }, (await read(id))?.etag);
const rowOf = async (id: AskId): Promise<AskRow | undefined> =>
  (await rig.service().find('agenda', { state: ['open', 'answered'] })).rows.find(each => each.id === id);
const needsThem = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(each => each.id);
const withFerret = async () =>
  (await rig.service().find('agenda', { in: `ferret:${WREN}`, state: ['open', 'answered'], reply: 'only' })).rows.map(
    each => each.id,
  );
const sent: { ferret: string; text: string; id: string }[] = [];
/** One look at the outbox, by a delivery that takes everything, or whose ferret has no room for it yet. */
const deliver = async (takes = true): Promise<void> => {
  clock += 10 * MINUTE;
  await new OutboxDrainer({
    store: rig.store(),
    nowMs: () => clock,
    warn: () => undefined,
    began: async ({ effectId }) => await rig.service().replyBegan(effectId),
    arrived: async ({ effectId }) => await rig.service().answerArrived(effectId, 'Wren'),
    delivery: () => ({
      send: async (ferret, text, id) => {
        if (!takes) throw new AskNotTypedError('busy');
        sent.push({ ferret, text, id });
      },
    }),
  }).drain();
};
/** One look at the outbox while its ferret is stopped and cannot be started. */
const refuseStart = async (): Promise<void> => {
  clock += 10 * MINUTE;
  await new OutboxDrainer({
    store: rig.store(),
    nowMs: () => clock,
    warn: () => undefined,
    waits: async ({ effectId }) => await rig.service().answerWaits(effectId, 'Wren'),
    delivery: () => ({
      send: async () => {
        throw new AskFerretStoppedError('no login has room');
      },
    }),
  }).drain();
};
const refusal = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'it was taken',
    (error: unknown) => (error as Error).message,
  );

describe('the two states', () => {
  test('a press: awaiting at once, working when the reply arrived, gone with what the ferret writes', async () => {
    const id = await make(COLOUR);
    expect((await rowOf(id))?.reply).toBeUndefined();
    later();
    const at = now();
    await press(id, 'white');
    expect((await rowOf(id))?.reply).toEqual({ ferret: WREN, state: 'awaiting', at });
    expect((await read(id))?.reply).toEqual({ ferret: WREN, state: 'awaiting', at });
    expect(await needsThem()).toEqual([]);
    await deliver(false);
    expect((await rowOf(id))?.reply?.state).toBe('awaiting');
    rig.published.changed.length = 0;
    await deliver();
    expect((await rowOf(id))?.reply).toEqual({ ferret: WREN, state: 'working', at });
    expect((await rig.service().show(id))?.reply?.state).toBe('working');
    expect(rig.published.changed).toContainEqual({ ask: id });
    expect(await withFerret()).toEqual([id]);
    later();
    await topics.finishAgenda(id, 'It is white now.', { ...meta(), by: WREN });
    expect((await rowOf(id))?.reply).toBeUndefined();
    expect(await withFerret()).toEqual([]);
    // What came of it is read, and waits for nothing.
    expect(await needsThem()).toEqual([]);
  });

  test('words on an open choice: it is the ferret’s turn, every button stays, and a press read before the words still counts', async () => {
    const id = await make(COLOUR);
    const before = await read(id);
    later();
    await write(id, 'Is the white one washable?');
    expect(await rowOf(id)).toMatchObject({ state: 'open', waiting: 'ferret', reply: { state: 'awaiting' } });
    expect(await needsThem()).toEqual([]);
    expect((await topics.ownAgendas(WREN))[0]).toMatchObject({ id, state: 'open', said: 'Is the white one washable?' });
    sent.length = 0;
    await deliver();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ferret).toBe(WREN);
    for (const part of [`The owner wrote about ^${id}`, 'Is the white one washable?', 'Green', 'White'])
      expect(sent[0]?.text).toContain(part);
    expect((await rowOf(id))?.reply?.state).toBe('working');
    // Its ferret answers and asks again: theirs once more.
    later();
    await put(id, COLOUR, { where: 'The white one is washable.' });
    expect(await needsThem()).toEqual([id]);
    expect((await rowOf(id))?.reply).toBeUndefined();
    later();
    await write(id, 'Good.');
    const { etag } = (await read(id)) as { etag: string };
    expect(before?.etag).not.toBe(etag);
    await topics.answerAgenda('asks', id, { etag, reply: { type: 'choice', choice: 'white' } } as never, meta(PHONE));
    expect(await rowOf(id)).toMatchObject({ state: 'answered', reply: { state: 'awaiting' } });
  });

  test('words on a question of the program about a ferret go to that ferret; new words of the program bring it back', async () => {
    const raise = async (why: string) =>
      (await rig
        .service()
        .view('git-accounts')
        .raise(
          {
            kind: 'task',
            title: 'Look at the gate of wren',
            why,
            raisedBy: 'daemon',
            about: { kind: 'ferret', ref: WREN },
            urgency: 2,
          } as never,
          { requestId: crypto.randomUUID(), raiseKey: 'gate:1', mode: 'standing' } as never,
        )) as AskId;
    const id = await raise('All is green.');
    later();
    await write(id, 'Wait for the paint first.');
    expect(await rowOf(id)).toMatchObject({ state: 'open', waiting: 'ferret', reply: { ferret: WREN } });
    expect(await needsThem()).toEqual([]);
    later();
    await raise('All is green.');
    expect(await needsThem()).toEqual([]);
    later();
    await raise('All is green, and the paint is dry.');
    expect(await needsThem()).toEqual([id]);
  });

  test('a ferret in a dialog reads nothing: words are refused there and the question stays with them', async () => {
    const id = (await rig
      .service()
      .view('conversation')
      .raise(
        {
          kind: 'permission',
          title: 'Allow a command?',
          why: 'wren stands still for it.',
          raisedBy: 'daemon',
          about: { kind: 'ferret', ref: WREN },
          urgency: 2,
        } as never,
        { requestId: crypto.randomUUID(), raiseKey: 'conversation.prompt:p:permission:f-wren:1' } as never,
      )) as AskId;
    expect(await refusal(write(id, 'Why?'))).toContain('no ferret reads words on this item');
    expect(await needsThem()).toEqual([id]);
  });

  test('a changed question refuses words written on the old one, and a second send of the same words is one', async () => {
    const id = await make(COLOUR);
    const old = (await read(id))?.etag;
    await put(id, COLOUR, { where: 'Only the white tin is here.' });
    expect(await refusal(topics.addWords('asks', id, 'Green', meta(PHONE), old))).toContain(
      'changed since you read it',
    );
    const { etag } = (await read(id)) as { etag: string };
    for (const _ of [1, 2]) await topics.addWords('asks', id, 'White then', { requestId: 'one-send', by: PHONE }, etag);
    sent.length = 0;
    await deliver();
    expect(sent.map(each => each.id)).toEqual([`more:${id}/one-send`]);
  });

  test('a long spoken reply goes whole to the ferret, and the item keeps its beginning', async () => {
    const id = await make(COLOUR);
    later();
    const long = `${'word '.repeat(3_000)}and that is all`;
    await write(id, long);
    expect((await topics.ownAgendas(WREN))[0]?.said).toMatch(/^word word .{2000,}…$/su);
    sent.length = 0;
    await deliver();
    expect(sent[0]?.text).toContain(long);
    expect(AgendaMoreSchema.safeParse({ more: 'x'.repeat(MORE_LIMIT + 1) }).success).toBe(false);
    expect(AgendaMoreSchema.safeParse({ more: 'x'.repeat(MORE_LIMIT) }).success).toBe(true);
  });

  test('a bare Got it on what only tells is no reply', async () => {
    const id = await make(TOLD);
    later();
    await answer(id, { type: 'got-it' });
    expect(await rowOf(id)).toMatchObject({ state: 'answered' });
    expect((await rowOf(id))?.reply).toBeUndefined();
  });
});

describe('it does not come back by itself', () => {
  test('a list sent with a step open: another word on it is no news, a new or reworded step is', async () => {
    const id = await make(LIST);
    await answer(id, { type: 'form', values: { steps: ['Give me the key'] } });
    later();
    await put(id, LIST, { where: 'I have the key and began.' });
    expect(await needsThem()).toEqual([]);
    later();
    await put(id, LIST, { where: 'The paint is mixed.' });
    expect(await needsThem()).toEqual([]);
    later();
    await put(id, LIST, {
      where: 'The paint is mixed.',
      steps: [LIST.steps[0], { id: 'dog', text: 'Keep the dog and the cat inside', detail: 'For one day.' }],
    });
    expect(await needsThem()).toEqual([id]);
  });

  test('a choice they pressed, put again with one word changed, is refused and says how; something new passes', async () => {
    const id = await make(COLOUR);
    await press(id, 'white');
    later();
    const again = {
      where: 'I washed the gate.',
      need: 'Please pick a colour for the garden gate, so that I can start.',
    };
    const why = await refusal(put(id, COLOUR, again));
    expect(why).toContain('the owner already answered this');
    expect(why).toContain('what is new');
    expect(await needsThem()).toEqual([]);
    await put(id, COLOUR, {
      where: 'The white tin is dry.',
      need: 'The white tin dried out over night. Shall I buy a new one, or take the green?',
    });
    expect(await needsThem()).toEqual([id]);
  });

  test('the same question as a new item: told once what they said, made with a reason', async () => {
    const id = await make(COLOUR);
    await press(id, 'white');
    later();
    const other = { title: 'Which colour should the garden gate have?' };
    const why = await refusal(make(COLOUR, other));
    for (const part of [`^${id}`, 'You chose White.', '2026-12-28 20:00', '--new --reason'])
      expect(why).toContain(part);
    expect(await needsThem()).toEqual([]);
    const made = (
      await topics.createItem(
        'asks',
        { item: file(COLOUR, other), newItem: { reason: 'The white tin is empty.' } } as never,
        meta(WREN),
        { topicsOff: true },
      )
    ).id;
    expect(await needsThem()).toEqual([made]);
  });

  test('another subject in the same words is another question', async () => {
    await press(await make(COLOUR), 'white');
    const made = await make(COLOUR, {
      title: 'Which colour for the kitchen door?',
      overview: [{ label: 'You wanted', text: 'A new coat of paint on the kitchen door' }],
    });
    expect(await needsThem()).toEqual([made]);
  });

  test('steps to do have no answers to compare: a second list in nearly the same words is made', async () => {
    const id = await make(LIST, { title: 'Before I paint the garden gate' });
    await answer(id, { type: 'form', values: { steps: LIST.steps.map(step => step.text) } });
    later();
    const made = await make(LIST, { title: 'Before I paint this garden gate', need: 'Do both today.' });
    expect(made).not.toBe(id);
    expect(await needsThem()).toEqual([made]);
  });

  test('one that is with its ferret and was put on Later wakes as what it was', async () => {
    const id = await make(COLOUR);
    await press(id, 'white');
    later();
    await topics.finishAgenda(id, 'It is white now.', { ...meta(), by: WREN });
    await rig
      .service()
      .ownerAction('host', { action: 'snooze', ask: id, until: new Date(clock + DAY).toISOString() } as never, meta());
    expect((await rowOf(id))?.waiting).toBe('snoozed');
    later(2 * DAY);
    expect(await rig.service().wake()).toBe(1);
    expect((await rowOf(id))?.waiting).toBe('ferret');
    expect(await needsThem()).toEqual([]);
  });

  test('what answers their own words is read, and comes back only when its ferret says they must see it', async () => {
    const [read1, must] = [
      await make(COLOUR),
      await make(COLOUR, { title: 'Where does the ladder go?', need: 'Say where.' }),
    ];
    for (const id of [read1, must]) await answer(id, { type: 'words', text: 'As you like it best.' });
    later();
    await topics.finishAgenda(read1, 'It is green.', { ...meta(), by: WREN });
    await topics.finishAgenda(must, 'It did not fit anywhere.', { ...meta(), by: WREN }, true);
    expect(await needsThem()).toEqual([must]);
  });

  test('a yes to a plan does not wake an item they replied to, only for being about the same task', async () => {
    const id = await make(TOLD, { links: { tasks: ['F1'] } });
    later();
    await write(id, 'And the other side?');
    const question = await topics.raiseAgenda(
      'board',
      {
        agenda: {
          title: 'Approve the plan: F1',
          premise: 'The other side of the fence.',
          context: '',
          whereWeAre: 'Nothing is built yet.',
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'approve', label: 'Approve' },
                  { id: 'not-now', label: 'Not now' },
                ],
                recommended: 'approve',
                why: 'Approve only if it is what you want.',
              },
              after: 'Work starts.',
            },
          ],
          links: { tasks: ['F1'], artifacts: [] },
        },
        urgency: 1,
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: 'board.spec:F1:v1' },
      WREN,
    );
    expect(await needsThem()).toEqual([question as AskId]);
    expect((await rowOf(id))?.reply).toMatchObject({ ferret: WREN });
  });
});

describe('a yes that a command waits for', () => {
  const program = () => rig.service().view('git-accounts');
  const raise = async (over: object = {}): Promise<AskId> =>
    await program().raise(
      {
        kind: 'choice',
        options: [{ label: 'Allow once' }, { label: 'No' }],
        title: 'Wren wants to merge pull request 12',
        why: 'All is green.',
        raisedBy: 'daemon',
        about: { kind: 'ferret', ref: WREN },
        urgency: 2,
        ...over,
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: `git-accounts.gh:${crypto.randomUUID()}:1` } as never,
    );

  test('words leave it with the ferret; asked anew it is theirs again, once, with what they wrote', async () => {
    const id = await raise();
    expect(await program().askedAgain?.(id)).toBe(false);
    expect((await rig.service().show(id))?.wrote).toBeUndefined();
    later();
    await write(id, 'Did you look at it on a phone?');
    await deliver();
    later(DAY);
    expect(await needsThem()).toEqual([]);
    expect((await rowOf(id))?.reply).toMatchObject({ ferret: WREN, state: 'working' });
    const before = await rig.service().show(id);
    expect(before?.wrote).toBeUndefined();

    expect(await program().askedAgain?.(id)).toBe(true);
    expect(await needsThem()).toEqual([id]);
    expect(await withFerret()).toEqual([]);
    const back = await rig.service().show(id);
    expect(back).toMatchObject({ state: 'open', version: before?.version, wrote: 'Did you look at it on a phone?' });
    expect(back?.reply).toBeUndefined();
    expect(await program().askedAgain?.(id)).toBe(false);

    later();
    await write(id, 'And on a tablet?');
    expect(await needsThem()).toEqual([]);
    expect(await program().askedAgain?.(id)).toBe(true);
    expect((await rig.service().show(id))?.wrote).toBe('And on a tablet?');
  });

  test('a question its ferret cannot bring back keeps its words off it and stays theirs', async () => {
    const id = (await rig
      .service()
      .view('mcp')
      .raise(
        {
          kind: 'permission',
          title: 'Use the MCP servers of this project?',
          why: 'Two are named in its files.',
          raisedBy: 'daemon',
          about: { kind: 'ferret', ref: WREN },
          urgency: 2,
        } as never,
        { requestId: crypto.randomUUID() } as never,
      )) as AskId;
    expect(await refusal(write(id, 'What do they do?'))).toContain('they stay yours');
    expect(await needsThem()).toEqual([id]);
  });

  test('a yes to a plan is asked again on an item of its ferret that names the task', async () => {
    const question = (await topics.raiseAgenda(
      'board',
      {
        agenda: {
          title: 'Approve the spec: the fence',
          premise: 'The fence.',
          context: '',
          whereWeAre: 'Nothing is built yet.',
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'approve', label: 'Approve' },
                  { id: 'not-now', label: 'Not now' },
                ],
                recommended: 'approve',
                why: 'Approve only if it is what you want.',
              },
              after: 'Work starts.',
            },
          ],
          links: { tasks: ['F1'], artifacts: [] },
        },
        urgency: 1,
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: 'board.spec:F1:v1' },
      WREN,
    )) as AskId;
    later();
    await write(question, 'Why wood and not metal?');
    await deliver();
    expect(await needsThem()).toEqual([]);
    later();
    const own = await make(TOLD, { title: 'Why wood', links: { tasks: ['F1'] } });
    expect(await needsThem()).toEqual([own]);
    expect((await rowOf(own))?.acts).toBe(1);
  });

  test('only who raised it brings it back, and nothing that is over or unknown', async () => {
    const id = await raise();
    later();
    await write(id, 'Wait a moment.');
    expect(await rig.service().view('board').askedAgain?.(id)).toBe(false);
    expect(await needsThem()).toEqual([]);
    await program().close(id, { reason: 'withdrawn' } as never, meta() as never);
    expect(await program().askedAgain?.(id)).toBe(false);
    expect(await program().askedAgain?.('A999' as AskId)).toBe(false);
  });
});

describe('a reply that did not arrive is no reply', () => {
  /** The ferret is gone, or what was typed is never confirmed: looked at until the row is ended. */
  const giveUp = async (kind: 'gone' | 'lost'): Promise<void> => {
    const drainer = new OutboxDrainer({
      store: rig.store(),
      nowMs: () => clock,
      warn: () => undefined,
      gone: async ({ effectId }) => await rig.service().answerNeverArrived(effectId, 'Wren'),
      lost: async ({ effectId }) => await rig.service().answerNotConfirmed(effectId, 'Wren'),
      delivery: () => ({
        send: async () => {
          if (kind === 'gone') throw new AskFerretGoneError('session not found');
        },
        ...(kind === 'lost' ? { receipt: async () => ({ state: 'failed', reason: 'timed_out' }) as never } : {}),
      }),
    });
    for (let look = 0; look < 8; look += 1) {
      later(10 * MINUTE);
      await drainer.drain();
    }
  };
  const LINES = { gone: 'is gone, so your answer did not arrive', lost: 'may not have your answer' } as const;

  for (const kind of ['gone', 'lost'] as const) {
    test(`${kind}: an item they answered is over, and says so`, async () => {
      const id = await make(COLOUR);
      later();
      await press(id, 'white');
      expect(await withFerret()).toEqual([id]);
      await giveUp(kind);
      expect(await rowOf(id)).toMatchObject({ state: 'answered' });
      expect((await rowOf(id))?.reply).toBeUndefined();
      expect(await withFerret()).toEqual([]);
      expect((await rig.service().show(id))?.delivery).toContain(LINES[kind]);
    });
    test(`${kind}: an open item they wrote on is theirs again, and says so`, async () => {
      const id = await make(COLOUR);
      later();
      await write(id, 'Is the white one washable?');
      expect(await needsThem()).toEqual([]);
      await giveUp(kind);
      expect(await needsThem()).toEqual([id]);
      expect((await rowOf(id))?.reply).toBeUndefined();
      const shown = await rig.service().show(id);
      expect(shown?.delivery).toContain(LINES[kind]);
      // Its own page has the talk; only a question of the program's shows their words by themselves.
      expect(shown?.wrote).toBeUndefined();
    });
  }

  test('words that are still on their way keep the item with its ferret when earlier ones were given up', async () => {
    const id = await make(COLOUR);
    later();
    await write(id, 'Is the white one washable?', 'one');
    later();
    await write(id, 'And the green one?', 'two');
    await rig.service().answerNotConfirmed(`more:${id}/one`, 'Wren');
    expect(await needsThem()).toEqual([]);
    await giveUp('gone');
    expect(await needsThem()).toEqual([id]);
    expect((await rig.service().show(id))?.delivery).toContain(LINES.gone);
  });

  test('an answer that waits for a stopped ferret is over until that has it', async () => {
    const id = await make(COLOUR);
    later();
    await press(id, 'white');
    const [effect] = await rig.store().rows<{ id: string }>({
      sql: "SELECT effect_id AS id FROM outbox WHERE effect_id LIKE 'deliver:%' LIMIT 1",
      params: [],
    });
    later();
    await rig.service().answerWaits(effect?.id as string, 'Wren');
    expect((await rowOf(id))?.reply).toBeUndefined();
    later();
    await rig.service().answerArrived(effect?.id as string, 'Wren');
    expect((await rowOf(id))?.reply).toMatchObject({ ferret: WREN });
  });
});

describe('a ferret that stands stopped works on nothing', () => {
  test('what they answered is over while it is stopped, with it again once it runs, and a later answer is on its way', async () => {
    const before = await make(COLOUR);
    const after = await make(COLOUR, { title: 'Which colour for the shed?', need: 'Pick a colour for the shed.' });
    later();
    await press(before, 'white');
    await deliver();
    expect(await withFerret()).toEqual([before]);
    expect(await rig.service().ferretsReplied()).toEqual([WREN]);

    later();
    const stopped = now();
    rig.published.changed.length = 0;
    await rig.service().ferretStands(WREN, async () => stopped);
    expect(rig.published.changed).toEqual([{ ask: before }]);
    expect((await rowOf(before))?.reply).toBeUndefined();
    expect((await rig.service().show(before))?.reply).toBeUndefined();
    expect((await read(before))?.reply).toBeUndefined();
    expect(await withFerret()).toEqual([]);
    expect(await rig.service().ferretsReplied()).toEqual([WREN]);
    // Said again it changes nothing.
    await rig.service().ferretStands(WREN, async () => stopped);
    expect(rig.published.changed).toHaveLength(1);

    later();
    await press(after, 'white');
    expect((await rowOf(after))?.reply?.state).toBe('awaiting');
    expect(await withFerret()).toEqual([after]);

    await rig.service().ferretStands(WREN, async () => undefined);
    expect([...(await withFerret())].sort()).toEqual([before, after].sort());
    // Archived: no later answer counts.
    await rig.service().ferretStands(WREN, async () => FOR_GOOD);
    expect(await withFerret()).toEqual([]);
  });

  test('an open item they wrote on says that its ferret was stopped, is asked of nobody, and is with it again once it runs', async () => {
    const own = await make(COLOUR);
    const program = (await rig
      .service()
      .view('git-accounts')
      .raise(
        {
          kind: 'task',
          title: 'Look at the gate of wren',
          why: 'All is green.',
          raisedBy: 'daemon',
          about: { kind: 'ferret', ref: WREN },
          urgency: 2,
        } as never,
        { requestId: crypto.randomUUID() } as never,
      )) as AskId;
    later();
    for (const id of [own, program]) await write(id, 'Is the white one washable?');
    await deliver();
    expect(await rig.service().ferretsReplied()).toEqual([WREN]);
    later();
    await rig.service().ferretStands(WREN, async () => now());
    for (const id of [own, program]) {
      expect(await rowOf(id)).toMatchObject({ state: 'open', reply: { ferret: WREN, state: 'stopped' } });
      expect((await read(id))?.reply?.state).toBe('stopped');
    }
    expect(await needsThem()).toEqual([]);
    // Words after the stop start it: they are on their way.
    later();
    await write(own, 'And the green one?');
    expect((await rowOf(own))?.reply?.state).toBe('awaiting');
    await rig.service().ferretStands(WREN, async () => undefined);
    expect((await rowOf(program))?.reply?.state).toBe('working');
  });

  for (const how of ['press', 'words'] as const)
    for (const when of ['before', 'after'] as const)
      test(`${how} ${when} the stop, and the ferret cannot be started: it says so, in one list, and is with the ferret once that runs`, async () => {
        const id = await make(COLOUR);
        const reply = async () => (how === 'press' ? await press(id, 'white') : await write(id, 'Is it washable?'));
        later();
        if (when === 'before') await reply();
        later();
        const stopped = now();
        await rig.service().ferretStands(WREN, async () => stopped);
        later();
        if (when === 'after') await reply();
        for (let look = 0; look < 12; look += 1) await refuseStart();
        later(7 * DAY);
        expect(await rig.service().show(id)).toMatchObject({ delivery: AsksService.waitsLine('Wren') });
        expect(await needsThem()).toEqual([]);
        // A press is over then, an open item under Done by this state.
        const standing = how === 'press' ? undefined : { ferret: WREN, state: 'stopped', waits: true };
        for (const shown of [await rowOf(id), await read(id)])
          if (standing === undefined) expect(shown?.reply).toBeUndefined();
          else expect(shown?.reply).toMatchObject(standing);
        if (how === 'words') {
          // More words try it once more, and say the same when it cannot start again.
          later();
          await write(id, 'And how long does it last?');
          expect((await rowOf(id))?.reply).toMatchObject({ state: 'awaiting' });
          await refuseStart();
          expect((await rowOf(id))?.reply).toMatchObject({ state: 'stopped', waits: true });
        }
        later();
        await rig.service().ferretStands(WREN, async () => undefined);
        await deliver();
        expect((await rowOf(id))?.reply?.state).toBe('working');
        if (how === 'words') expect((await rig.service().show(id))?.delivery).toBeUndefined();
      });

  test('a stop and a start told at once end as the last one says, and a look that fails stops no later one', async () => {
    const id = await make(COLOUR);
    later();
    await press(id, 'white');
    await deliver();
    later();
    const reading = Promise.withResolvers<string | undefined>();
    const slow = rig.service().ferretStands(WREN, async () => await reading.promise);
    const quick = rig.service().ferretStands(WREN, async () => undefined);
    await Bun.sleep(0);
    reading.resolve(now());
    await Promise.all([slow, quick]);
    expect((await rowOf(id))?.reply?.state).toBe('working');
    await expect(
      rig.service().ferretStands(WREN, async () => await Promise.reject(new Error('the ferrets cannot be read'))),
    ).rejects.toThrow('cannot be read');
    await rig.service().ferretStands(WREN, async () => now());
    expect((await rowOf(id))?.reply).toBeUndefined();
  });

  test('a list that reads only what changed hears of a stop, and a ferret that holds no answer writes nothing', async () => {
    const id = await make(COLOUR);
    await rig.service().ferretStands(WREN, async () => now());
    expect(await rig.service().ferretsReplied()).toEqual([]);
    later();
    await press(id, 'white');
    const { version } = await rig.service().find('agenda', { state: ['answered'] });
    await rig.service().ferretStands(WREN, async () => FOR_GOOD);
    const delta = await rig.service().find('agenda', { state: ['answered'], since: version } as never);
    expect(delta.rows.map(row => [row.id, row.reply])).toEqual([[id, undefined]]);
  });
});
