/**
 * THE ANSWERS THIS DEVICE GIVES: an answer hides its ask at once, goes through the daemon's existing answer route under ONE
 * request id, and ends as sent, maybe-applied, or a refusal that puts the ask back with the daemon's own words.
 */
import { describe, expect, test } from 'bun:test';
import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import { AGENDA_QUERY } from '../../../app/lib/ask-find.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { peekKept, putKept } from '../../../app/hooks/use-kept.ts';
import { olderFormKeptKey } from '../../../app/lib/older-form.ts';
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
  test('puts the ask back where it was with the daemon’s own words, and reads the lists again', async () => {
    const t = await setup();
    t.world.daemon.answer = { status: 409, code: 'ask_changed', message: 'The ask changed.' };
    const refused = await t.answers.give(D, row(1), { action: 'dismiss', id: 'A1' }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: 'ask_changed', message: 'The ask changed.' });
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

  test('the picks of an OLDER form that went with it are forgotten once the daemon took it; another ask’s stay', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1', { daemonId: 'daemon-a', itemId: 'A1' }));
    const t = await setup([row(1)], backend);
    putKept(t.store, olderFormKeptKey('daemon-a', 'A1'), 'picks of A1');
    putKept(t.store, olderFormKeptKey('daemon-a', 'A2'), 'picks of A2');
    await t.answers.outbox.start();
    await flush();
    expect(peekKept(t.store, olderFormKeptKey('daemon-a', 'A1'))).toBe('');
    expect(peekKept(t.store, olderFormKeptKey('daemon-a', 'A2'))).toBe('picks of A2');
  });

  test('...and stay when the daemon refused the answer', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-2', { daemonId: 'daemon-a', itemId: 'A1' }));
    const t = await setup([row(1)], backend);
    t.world.daemon.answer = { status: 403, code: 'forbidden', message: 'No.' };
    putKept(t.store, olderFormKeptKey('daemon-a', 'A1'), 'picks of A1');
    await t.answers.outbox.start();
    await flush();
    expect(peekKept(t.store, olderFormKeptKey('daemon-a', 'A1'))).toBe('picks of A1');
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
