/**
 * THE ANSWERS THIS DEVICE GIVES: an answer hides its ask at once, goes through the daemon's existing answer route under ONE
 * request id, and ends as sent, maybe-applied, or a refusal that puts the ask back with the daemon's own words.
 */
import { describe, expect, test } from 'bun:test';
import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import { earlySends } from '@ferretry/plugin-conversation/contract';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { forgetKept, peekKept, putKept } from '../../../app/hooks/use-kept.ts';
import { answerSendId } from '../../../app/lib/answer-send-id.ts';
import { AgendaAnswers, TOO_OLD } from '../../../app/lib/ask-answers.ts';
import { NOT_SURE } from '../../../app/lib/answer-words.ts';
import { AGENDA_QUERY } from '../../../app/lib/ask-find.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { flush, stored } from '../../support/app/outbox-harness.ts';

const D = daemonId('daemon-a');

const setup = async (rows = [row(1), row(2)], backend = new MemoryAgendaOutboxBackend()) => {
  const world = askWorld({ '': page(rows) });
  const store = new AskStore();
  const client = world.client();
  await store.read(D, client, AGENDA_QUERY);
  const answered: string[] = [];
  const answers = new AgendaAnswers(
    store,
    () => client,
    daemon => void answered.push(daemon),
    {
      backend,
      locks: null,
      setTimer: () => 0,
      clearTimer: () => undefined,
    },
  );
  const ids = (): string[] => store.list(D, AGENDA_QUERY).rows.map(each => each.id as string);
  const posts = () => world.daemon.asked.filter(each => each.route.startsWith('POST'));
  return { world, store, answers, answered, ids, posts };
};

describe('giving an answer', () => {
  test('hides the ask, sends it to its ferret under one request id, and says it was sent', async () => {
    const t = await setup();
    const body = { action: 'dismiss', id: 'A1' } as const;
    const giving = t.answers.give(D, row(1), body);
    expect(t.ids()).toEqual(['A2']);
    expect(await giving).toBe('sent');
    expect(t.posts()).toHaveLength(1);
    expect(t.posts()[0]).toMatchObject({
      route: 'POST /v1/ferrets/:ferretId/agenda',
      params: { ferretId: 'ferret-1' },
      body,
    });
    expect(t.posts()[0]?.headers?.['x-fy-request-id']).toMatch(/\S+/);
    expect(t.answered).toEqual(['daemon-a']);
    expect(t.answers.outbox.snapshot()).toEqual([]);
  });

  test('sends an ask about the machine itself through the machine’s own route', async () => {
    const t = await setup();
    const machineAsk = { ...row(3), from: undefined, about: { kind: 'machine' } } as never;
    await t.answers.give(D, machineAsk, { action: 'dismiss', id: 'A3' });
    expect(t.posts()[0]?.route).toBe('POST /v1/machine/agenda');
    expect(t.posts()[0]?.params).toBeUndefined();
    expect(MACHINE_AGENDA_ID).toBeString();
  });

  test('says "maybe" when the daemon says it may have applied the answer', async () => {
    const t = await setup();
    t.world.daemon.answer = { status: 409, code: 'outcome_unknown', message: 'maybe' };
    expect(await t.answers.give(D, row(1), { action: 'dismiss', id: 'A1' })).toBe('maybe');
    expect(t.answered).toEqual(['daemon-a']);
    expect(t.ids()).toEqual(['A2']);
  });

  test('says "maybe" when another tab sent it first', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const t = await setup([row(1)], backend);
    t.world.daemon.hang = false;
    t.world.daemon.answer = { status: 503 };
    const giving = t.answers.give(D, row(1), { action: 'dismiss', id: 'A1' });
    await flush();
    const [mine] = await backend.all();
    await backend.delete((mine as { id: string }).id);
    t.world.daemon.answer = { status: 200 };
    await t.answers.outbox.drainAll();
    expect(await giving).toBe('maybe');
  });
});

describe('a refusal', () => {
  // An app is often newer than a computer: a 400 for the shape of an answer is said in plain words, only where newer fields can be the reason.
  test.each([
    [{ type: 'form', values: { bed: 'North' }, text: 'Mind the frost.' }, TOO_OLD],
    [{ type: 'form', values: { bed: 'North' }, fromBefore: ['bed'] }, TOO_OLD],
    [{ type: 'got-it', text: 'All three are done.' }, TOO_OLD],
    [{ type: 'got-it' }, 'the request body is invalid'],
    [{ type: 'form', values: { bed: 'North' } }, 'the request body is invalid'],
    [{ type: 'words', text: 'Later.' }, 'the request body is invalid'],
  ] as const)(
    'says that the computer needs an update for %j only when it does not know its fields',
    async (reply, message) => {
      const t = await setup();
      t.world.daemon.answer = { status: 400, code: 'invalid_request', message: 'the request body is invalid' };
      const posted = await t.answers.reply(D, row(1), { etag: 'A1.v1' }, reply);
      await expect(posted.outcome).rejects.toMatchObject({ status: 400, code: 'invalid_request', message });
    },
  );

  test('puts the ask back where it was with the daemon’s own words, and reads the lists again', async () => {
    const t = await setup();
    t.world.daemon.answer = { status: 409, code: 'refused', message: 'The ask changed.' };
    const refused = await t.answers.give(D, row(1), { action: 'dismiss', id: 'A1' }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: 'refused', message: 'The ask changed.' });
    expect(t.ids()).toEqual(['A1', 'A2']);
    expect(t.posts()).toHaveLength(1);
    // The ask is reread through the lists, not by the refusal itself.
    expect(t.answered).toEqual([]);
  });

  test('reads the lists again when what was refused is no row (nothing to put back)', async () => {
    const t = await setup();
    t.world.daemon.answer = { status: 403, code: 'forbidden', message: 'No.' };
    const partial = { id: row(1).id, from: 'ferret-1', about: { kind: 'machine' } } as never;
    await expect(t.answers.give(D, partial, { action: 'dismiss', id: 'A1' })).rejects.toMatchObject({ status: 403 });
    expect(t.answered).toEqual(['daemon-a']);
  });

  test('hides nothing for an unsnooze, and reads the lists again when it is refused', async () => {
    const t = await setup();
    t.world.daemon.answer = { status: 403, code: 'forbidden', message: 'No.' };
    const giving = t.answers.give(D, row(1), { action: 'unsnooze', id: 'A1' });
    expect(t.ids()).toEqual(['A1', 'A2']);
    await expect(giving).rejects.toMatchObject({ status: 403 });
    expect(t.ids()).toEqual(['A1', 'A2']);
    expect(t.answered).toEqual(['daemon-a']);
  });
});

describe('an answer whose screen goes on at once', () => {
  const agenda = row(1, { type: 'agenda' });
  const KEY = 'daemon-a/A1/words';
  const drafts = { [KEY]: 'not yet, the roof first' };
  const reply = { type: 'got-it' } as const;

  test('is done when it is on this device, not when the machine has answered', async () => {
    const t = await setup([agenda, row(2)]);
    let open!: () => void;
    const held = new Promise<void>(resolve => {
      open = resolve;
    });
    t.world.daemon.routes = { 'POST /v1/agendas/:id/answer': () => held.then(() => ({ answered: true })) };
    putKept(t.store, KEY, drafts[KEY] ?? '');
    const posting = t.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts);
    // In the frame of the press, before anything was awaited.
    expect(t.ids()).toEqual(['A2']);
    const posted = await posting;
    expect(posted.kept).toBe(true);
    expect(t.answers.onItsWay(D, 'A1')).toBe(true);
    expect(peekKept(t.store, KEY)).toBe('not yet, the roof first');
    open();
    expect(await posted.outcome).toBe('sent');
    expect(t.posts()).toHaveLength(1);
    expect(t.posts()[0]).toMatchObject({ params: { id: 'A1' }, body: { etag: 'A1.v1', reply } });
    expect(t.posts()[0]?.headers?.['x-fy-request-id']).toMatch(/\S+/);
    // The machine has it: only now the words leave this device.
    expect(peekKept(t.store, KEY)).toBe('');
    expect(t.answers.onItsWay(D, 'A1')).toBe(false);
    expect(t.answered).toEqual(['daemon-a']);
  });

  test('keeps words that were written after it went', async () => {
    const t = await setup([agenda]);
    putKept(t.store, KEY, 'something newer');
    await (await t.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts)).outcome;
    expect(peekKept(t.store, KEY)).toBe('something newer');
    forgetKept(t.store, KEY);
  });

  test.each([
    ['ask_changed', 'Your answer did not count: this changed in the meantime. Look at it again.'],
    ['closed', 'This question is already closed.'],
    ['forbidden', 'No.'],
  ])('comes back with its words when the machine says %s, and says why', async (code, message) => {
    const t = await setup([agenda, row(2)]);
    t.world.daemon.answer = { status: 409, code, message: 'No.' };
    const posted = await t.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts);
    await expect(posted.outcome).rejects.toMatchObject({ code, message });
    expect(t.ids()).toEqual(['A1', 'A2']);
    expect(peekKept(t.store, KEY)).toBe('not yet, the roof first');
    expect(t.answers.refusalOf(D, 'A1')?.message).toBe(message);
    expect(t.answers.refusalOf(D, 'A2')).toBeUndefined();
    // Answered again: the old line goes, and the new answer is another request.
    t.world.daemon.answer = { status: 200 };
    const again = await t.answers.reply(D, agenda, { etag: 'A1.v2' }, reply, drafts);
    expect(t.answers.refusalOf(D, 'A1')).toBeUndefined();
    expect(await again.outcome).toBe('sent');
    const ids = t.posts().map(each => each.headers?.['x-fy-request-id']);
    expect(new Set(ids).size).toBe(2);
    expect(peekKept(t.store, KEY)).toBe('');
  });

  test('keeps a line that broke as an answer on its way, under the same request id', async () => {
    const t = await setup([agenda]);
    t.world.daemon.answer = { status: 503 };
    const posted = await t.answers.reply(D, agenda, { etag: 'A1.v1' }, reply);
    await flush();
    expect(t.answers.onItsWay(D, 'A1')).toBe(true);
    expect(t.ids()).toEqual([]);
    t.world.daemon.answer = { status: 200 };
    await t.answers.outbox.drainAll();
    expect(await posted.outcome).toBe('sent');
    expect(new Set(t.posts().map(each => each.headers?.['x-fy-request-id'])).size).toBe(1);
  });

  test('says maybe when the machine cannot say what became of it', async () => {
    const t = await setup([agenda]);
    t.world.daemon.answer = { status: 409, code: 'outcome_unknown' };
    putKept(t.store, KEY, drafts[KEY] ?? '');
    expect(await (await t.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts)).outcome).toBe('maybe');
    // Nobody knows, so nothing of his is let go, and the item says so in its list.
    expect(peekKept(t.store, KEY)).toBe('not yet, the roof first');
    expect(t.answers.refusalOf(D, 'A1')?.message).toBe(NOT_SURE);
    expect(t.ids()).toEqual(['A1']);
    forgetKept(t.store, KEY);
  });

  test('says maybe over a closed browser too, with the words', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const before = await setup([agenda], backend);
    before.world.daemon.answer = { status: 503 };
    await before.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts);
    expect(before.answers.wordsOnTheirWay(D, 'A1', KEY)).toBe('not yet, the roof first');
    await flush();
    before.answers.outbox.stop();

    const after = await setup([agenda], backend);
    after.world.daemon.answer = { status: 409, code: 'outcome_unknown' };
    await after.answers.start();
    await flush();
    expect(after.answers.wordsOnTheirWay(D, 'A1', KEY)).toBeUndefined();
    expect(peekKept(after.store, KEY)).toBe('not yet, the roof first');
    expect(after.answers.refusalOf(D, 'A1')?.message).toBe(NOT_SURE);
    // Closed again before he looked: the row holds the words where this device kept no other copy.
    forgetKept(after.store, KEY);
    const third = await setup([agenda], backend);
    await third.answers.start();
    expect(peekKept(third.store, KEY)).toBe('not yet, the roof first');
    expect(third.posts()).toEqual([]);
    forgetKept(third.store, KEY);
  });

  test('never takes the words of a secret prompt, and hides nothing for them', async () => {
    const secret = row(1, { type: 'input' });
    const t = await setup([secret]);
    await expect(t.answers.reply(D, secret, { etag: 'A1.v1' }, reply)).rejects.toThrow('input form');
    expect(t.ids()).toEqual(['A1']);
    expect(t.answers.outbox.snapshot()).toEqual([]);
  });

  test('over a closed browser: the item stays out of the lists, and goes out once', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const before = await setup([agenda, row(2)], backend);
    before.world.daemon.answer = { status: 503 };
    putKept(before.store, KEY, drafts[KEY] ?? '');
    await before.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts);
    await flush();
    before.answers.outbox.stop();

    const after = await setup([agenda, row(2)], backend);
    after.world.daemon.answer = { status: 503 };
    await after.answers.start();
    expect(after.ids()).toEqual(['A2']);
    after.world.daemon.answer = { status: 200 };
    await after.answers.outbox.drainAll();
    await flush();
    expect(after.answers.onItsWay(D, 'A1')).toBe(false);
    const ids = [...before.posts(), ...after.posts()].map(each => each.headers?.['x-fy-request-id']);
    expect(new Set(ids).size).toBe(1);
    expect(peekKept(after.store, KEY)).toBe('');
  });

  test('over a closed browser, and then refused: the words are back, and the item with them', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const before = await setup([agenda], backend);
    before.world.daemon.answer = { status: 503 };
    await before.answers.reply(D, agenda, { etag: 'A1.v1' }, reply, drafts);
    await flush();
    before.answers.outbox.stop();

    const after = await setup([agenda], backend);
    after.world.daemon.answer = { status: 409, code: 'ask_changed' };
    await after.answers.start();
    await flush();
    expect(peekKept(after.store, KEY)).toBe('not yet, the roof first');
    expect(after.answers.refusalOf(D, 'A1')?.message).toBe(
      'Your answer did not count: this changed in the meantime. Look at it again.',
    );
    await after.store.refresh(D, after.world.client());
    expect(after.ids()).toEqual(['A1']);
    after.answers.seen(D, 'A1');
    expect(after.answers.refusalOf(D, 'A1')).toBeUndefined();
    forgetKept(after.store, KEY);
  });

  test('an Undo hides nothing and is not on its way as an answer', async () => {
    const t = await setup([row(1)]);
    t.world.daemon.answer = { status: 503 };
    await t.answers.post(D, row(1), { route: 'act', body: { action: 'unsnooze', id: 'A1' } });
    expect(t.ids()).toEqual(['A1']);
    expect(t.answers.onItsWay(D, 'A1')).toBe(false);
  });
});

describe('an answer kept before a reload', () => {
  test('reaches the daemon with nobody waiting, and the lists are read again', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1', { daemonId: 'daemon-a' }));
    const t = await setup([row(1)], backend);
    await t.answers.outbox.start();
    await flush();
    expect(t.posts().map(each => each.headers?.['x-fy-request-id'])).toEqual(['old-1']);
    expect(t.answered).toEqual(['daemon-a']);
  });

  test('is only kept for this page when the browser has no IndexedDB', async () => {
    const world = askWorld();
    const answers = new AgendaAnswers(
      new AskStore(),
      () => world.client(),
      () => undefined,
      { locks: null },
    );
    expect(
      await (await answers.outbox.submit({ daemonId: 'd', ferretId: 'f', request: { route: 'act', body: {} } }))
        .settled,
    ).toEqual({ ok: true });
    answers.outbox.stop();
  });
});

describe('the card of a press, before the daemon’s own', () => {
  const round = (rounds: number) =>
    ({
      etag: 'A1.v1',
      action: { type: 'choice', options: [{ id: 'now', label: 'Ship now' }] },
      agenda: { rounds: Array.from({ length: rounds }, () => ({})) },
    }) as never;
  const clear = (): void => {
    for (const card of earlySends.snapshot()) earlySends.remove(card.sendId);
  };

  test('a pick stands in the ferret’s chat at once, under the id of the real card', async () => {
    clear();
    const t = await setup();
    const posted = await t.answers.reply(D, row(1), round(3), { type: 'choice', choice: 'now' });
    await flush();
    const cards = earlySends.snapshot();
    expect(cards.map(card => [card.sendId, card.ferretId, card.daemonId])).toEqual([
      [String(await answerSendId('A1', 3)), 'ferret-1', 'daemon-a'],
    ]);
    expect(cards[0]?.message).toBe('The owner answered ^A1 (Ask 1): chose\nShip now (now)');
    await posted.outcome;
    // The machine has the press, but its own card is not in the chat yet: the early one stays until the chat drops it.
    expect(earlySends.snapshot()).toHaveLength(1);
    clear();
  });

  test('a refusal takes the card away: the machine will not make one', async () => {
    clear();
    const t = await setup();
    let stood = false;
    const stop = earlySends.subscribe(() => (stood ||= earlySends.snapshot().length > 0));
    t.world.daemon.answer = { status: 409, code: 'closed', message: 'answered by someone else' };
    const posted = await t.answers.reply(D, row(1), round(1), { type: 'choice', choice: 'now' });
    await posted.outcome.catch(() => undefined);
    await flush();
    stop();
    // It stood at the press, and the refusal took it away: no card stays for an answer that was not taken.
    expect(stood).toBe(true);
    expect(earlySends.snapshot()).toEqual([]);
  });

  test('where no card will come there is none: a Got it, words, later, an item no ferret raised', async () => {
    clear();
    const t = await setup();
    await t.answers.reply(D, row(1), round(1), { type: 'got-it' });
    await t.answers.reply(D, row(2), round(1), { type: 'words', text: 'hello' });
    await flush();
    expect(earlySends.snapshot()).toEqual([]);
    const noFerret = { ...row(3), from: undefined } as never;
    const t2 = await setup([row(3)]);
    await t2.answers.reply(D, noFerret, round(1), { type: 'choice', choice: 'now' });
    await flush();
    expect(earlySends.snapshot()).toEqual([]);
  });

  test('a press from a place that does not hold the round (no rounds known) leaves the card to the daemon', async () => {
    clear();
    const t = await setup();
    await t.answers.reply(D, row(1), { etag: 'A1.v1' }, { type: 'choice', choice: 'now' });
    await flush();
    expect(earlySends.snapshot()).toEqual([]);
  });
});
