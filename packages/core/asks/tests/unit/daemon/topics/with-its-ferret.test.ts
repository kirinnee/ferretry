/**
 * AFTER A REPLY AN ITEM IS WITH ITS FERRET, over the real store: on no list of what waits for the owner, `awaiting` until the reply arrived, `working` after,
 * and back with them only when its ferret puts something new there that needs them. One row for each way an answered item once came back by itself.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import {
  AgendaMoreSchema,
  AskNotTypedError,
  type AskId,
  type AskRow,
  MORE_LIMIT,
} from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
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
    delivery: () => ({
      send: async (ferret, text, id) => {
        if (!takes) throw new AskNotTypedError('busy');
        sent.push({ ferret, text, id });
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
