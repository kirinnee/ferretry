import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  type AsksApiV2,
  oneOffHash,
  oneOffTopicKey,
  PLAIN_INPUT_SUBJECT,
  requestSaid,
} from '@ferretry/core-asks/contract/v2';
import { oneOffAsksRig } from '../../../../../../../scripts/test-support/one-off-asks.ts';
import { InputRequestFiles, InputSetFiles, InputSignInFiles } from '../../../../contract/index.ts';
import { InputAsksAdapter, inputRaiseKey, openInputCard } from '../../../../daemon/adapters/inputs/asks.ts';
import { InputStateJournal } from '../../../../daemon/adapters/inputs/journal.ts';
import { type InputCard, SIGN_IN_TITLE } from '../../../../daemon/lib/inputs/ports.ts';
import { type AgendaId, type InputRequest, INPUT_JOURNAL_EVENT_TYPES } from '../../../../daemon/lib/inputs/wire.ts';

const ID = 'c'.repeat(32);
const AT = '2026-12-18T00:00:00.000Z';
const UNTIL = '2099-01-01T00:00:00.000Z';
const card = (over: Partial<InputCard> = {}): InputCard => ({
  requestId: ID,
  title: 'Input',
  ask: 'Type the code',
  prompt: 'Code:',
  blocking: true,
  expiresAt: UNTIL,
  ...over,
});
async function fixture() {
  const system = await oneOffAsksRig();
  const folder = new MemoryStateFolder();
  const connect = () => {
    const { asks, topics } = system.connect();
    const records = new InputStateJournal(
      folder.port([InputRequestFiles, InputSetFiles, InputSignInFiles]),
      async () => undefined,
      () => AT,
      async request => await adapter.reconcile(request),
    );
    const adapter = new InputAsksAdapter(asks, records);
    return { asks, topics, records, adapter };
  };
  const persist = async (
    records: InputStateJournal,
    agendaItemId: AgendaId,
    state: InputRequest['state'] = 'pending',
    requestId = ID,
    expiresAt = UNTIL,
  ) => {
    const request = {
      id: requestId,
      sessionId: 'f1',
      agendaItemId,
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'Code:',
      fields: [{ id: 'value', sensitivity: 'code' }],
      sensitivity: 'code',
      submit: 'offer-owner',
      raisedAt: AT,
      expiresAt,
      state,
    } as InputRequest;
    await records.publish(
      'f1',
      {
        requestId,
        agendaItemId,
        sessionId: 'f1',
        target: request.target,
        sensitivity: 'code',
        type: state === 'pending' ? INPUT_JOURNAL_EVENT_TYPES.requested : INPUT_JOURNAL_EVENT_TYPES.delivered,
        state,
        expiresAt,
        at: AT,
      },
      request,
    );
  };
  return { ...system, folder, connect, persist };
}
/** What an older build made beside an input card: a small agenda and its topic that say the same again. */
const oldTwin = async (asks: { oneOff: NonNullable<AsksApiV2['oneOff']> }, key: string) =>
  await asks.oneOff({ key, title: 'The same again', premise: 'p', after: 'a' });
const successful = (result: Awaited<ReturnType<InputAsksAdapter['raise']>>): AgendaId => {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result.id;
};

describe('producer-driven one-off reconciliation with real Vault and Asks SQLite', () => {
  test('a value that is not secret stands in Asks under the very title a list may say', async () => {
    const f = await fixture();
    try {
      const { adapter, asks } = f.connect();
      const id = successful(await adapter.raise('f1', card({ title: 'Needs an answer', ask: 'Which port?' })));
      expect((await asks.show(id as never))?.title).toBe(PLAIN_INPUT_SUBJECT);
    } finally {
      await f.rig.dispose();
    }
  });

  test('a sign-in stands in Asks by its fixed title and one word, with no sentence that sends the owner elsewhere', async () => {
    const f = await fixture();
    try {
      const { adapter, asks } = f.connect();
      const id = successful(await adapter.raise('f1', card({ title: SIGN_IN_TITLE, ask: 'Sign in' })));
      const item = await asks.show(id as never);
      expect([item?.title, item?.why, item?.howToResolve]).toEqual([SIGN_IN_TITLE, 'Sign-in', undefined]);
    } finally {
      await f.rig.dispose();
    }
  });

  test('a card says how its request ended: a value that was given, none in time, or taken back; also after a restart', async () => {
    const past = '2026-12-17T00:00:00.000Z';
    for (const [state, expiresAt, reason, said] of [
      ['delivered', UNTIL, 'approved', 'answered'],
      ['expired', past, 'expired', 'late'],
      ['pending', past, 'expired', 'late'],
      ['cancelled', UNTIL, 'withdrawn', 'other'],
      ['refused', UNTIL, 'withdrawn', 'other'],
    ] as const)
      for (const restarts of [false, true]) {
        const f = await fixture();
        try {
          const first = f.connect();
          const id = successful(await first.adapter.raise('f1', card()));
          await f.persist(first.records, id, state, ID, expiresAt);
          if (restarts) await f.connect().adapter.sweep();
          else await first.adapter.close('f1', id, 'It ended.');
          const over = await first.asks.show(id as never);
          expect([state, restarts, over?.state, over?.closeReason]).toEqual([state, restarts, 'dismissed', reason]);
          const { raiser = '', raiseKey, closeReason, answer } = over as NonNullable<typeof over>;
          expect(requestSaid({ raiser, raiseKey, closeReason, answer: answer as undefined })).toBe(said);
        } finally {
          await f.rig.dispose();
        }
      }
  });

  test('a code that did not go through: the card of the first one was answered, and the new one waits', async () => {
    const f = await fixture();
    try {
      const { adapter, asks, records } = f.connect();
      const first = successful(await adapter.raise('f1', card()));
      await f.persist(records, first, 'delivered');
      await adapter.close('f1', first, 'Sent.');
      const second = successful(await adapter.raise('f1', card({ generation: 1 })));
      expect((await asks.show(first as never))?.closeReason).toBe('approved');
      expect((await asks.show(second as never))?.state).toBe('open');
    } finally {
      await f.rig.dispose();
    }
  });

  test('only the last card of a request says that the value was given: one that gave way to it was taken back', async () => {
    const f = await fixture();
    try {
      const { adapter, asks, records } = f.connect();
      const first = successful(await adapter.raise('f1', card()));
      await f.persist(records, first);
      const second = successful(await adapter.raise('f1', card({ generation: 1 })));
      await f.persist(records, second, 'delivered');
      const reasons = async () => [
        (await asks.show(first as never))?.closeReason,
        (await asks.show(second as never))?.closeReason,
      ];
      await adapter.close('f1', second, 'Sent.');
      expect(await reasons()).toEqual(['withdrawn', 'approved']);
      // The first one still open beside it (its close was lost): the next pass takes it back too, never as given.
      await f.reopen(first);
      await adapter.sweep();
      expect(await reasons()).toEqual(['withdrawn', 'approved']);
    } finally {
      await f.rig.dispose();
    }
  });

  test('an ended unpublished producer intent stays ended when its Asks projection cannot be read', async () => {
    const f = await fixture();
    try {
      const { adapter, asks, records } = f.connect();
      const id = successful(await adapter.raise('f1', card()));
      // The initial journal publish never landed, and Asks cannot be read while the producer ends.
      const show = asks.show;
      asks.show = async () => {
        throw new Error('Asks read is unavailable');
      };
      await adapter.close('f1', id, 'The producer ended before its journal publish');
      asks.show = show;
      expect(await records.currentCard(ID)).toBeUndefined();
      // On recovery the same level-triggered pass sees no desired request and finishes both closes.
      await adapter.sweep();
      expect((await asks.show(id as never))?.state).toBe('dismissed');
      expect((await asks.find({ keyPrefix: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
    } finally {
      await f.rig.dispose();
    }
  });

  test('a stale agenda reopened at a newer version is reconciled again instead of replaying an old close receipt', async () => {
    const f = await fixture();
    try {
      const { adapter, asks, records } = f.connect();
      const first = successful(await adapter.raise('f1', card()));
      await f.persist(records, first);
      await oldTwin(asks, inputRaiseKey(ID));
      const oldAgenda = (await asks.find({ key: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows[0];
      const current = successful(await adapter.raise('f1', card({ generation: 1 })));
      await f.persist(records, current);
      expect((await asks.find({ key: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
      await f.reopen(oldAgenda?.id as string);
      await adapter.sweep();
      expect((await asks.find({ key: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
      expect((await asks.find({ key: inputRaiseKey(ID, 1), state: ['open'] })).rows).toHaveLength(1);
      const before = await f.rig.db().read('SELECT id, state, version FROM asks ORDER BY id', []);
      await adapter.sweep();
      expect(await f.rig.db().read('SELECT id, state, version FROM asks ORDER BY id', [])).toEqual(before);
    } finally {
      await f.rig.dispose();
    }
  });
  test('legacy pending records keep unknown generations without guessing from Asks; explicit raises migrate them and expiry is a pure read', async () => {
    const f = await fixture();
    try {
      const first = f.connect();
      const id = successful(await first.adapter.raise('f1', card()));
      await f.persist(first.records, id);
      await oldTwin(first.asks, inputRaiseKey(ID));
      const record = JSON.parse(f.folder.raw(InputRequestFiles, ID) as string);
      delete record.card;
      f.folder.plant(InputRequestFiles, JSON.stringify(record), ID);
      const legacy = f.connect();
      expect(await legacy.records.currentCard(ID)).toBeNull();
      await legacy.adapter.sweep();
      expect((await legacy.asks.find({ key: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toHaveLength(1);
      const newer = successful(await legacy.adapter.raise('f1', card({ generation: 1, chain: 'A9' as AgendaId })));
      await f.persist(legacy.records, newer);
      await legacy.records.history(() => true);
      expect(await legacy.records.promptForCard('f1', newer)).toBe('Code:');
      expect(await legacy.records.promptForCard('other', newer)).toBeUndefined();
      expect(await legacy.records.promptForCard('f1', 'A999' as AgendaId)).toBeUndefined();
      const migrated = JSON.parse(f.folder.raw(InputRequestFiles, ID) as string);
      expect(migrated.card.generation).toBe(1);
      migrated.expiresAt = AT;
      f.folder.plant(InputRequestFiles, JSON.stringify(migrated), ID);
      const expired = f.connect();
      expect((await expired.records.currentCard(ID))?.pending).toBe(false);
      await expired.adapter.sweep();
      expect((await expired.asks.find({ keyPrefix: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
      expect(JSON.parse(f.folder.raw(InputRequestFiles, ID) as string).state).toBe('pending');
    } finally {
      await f.rig.dispose();
    }
  });
  test('a home of an older build: after the start each request stands once and unchanged, the small agendas an older build made beside them stay (ordinary items), and one more start writes nothing', async () => {
    const f = await fixture();
    try {
      const ids = ['1', '2', '3'].map(each => each.repeat(32));
      const old = f.connect();
      const cards: AgendaId[] = [];
      for (const requestId of ids) {
        const id = successful(await old.adapter.raise('f1', card({ requestId })));
        await f.persist(old.records, id, 'pending', requestId);
        await oldTwin(old.asks, inputRaiseKey(requestId));
        cards.push(id);
      }
      // Every restart opens the store again, so each read goes through the connection of its own process.
      let now = old;
      const own = async () => await Promise.all(cards.map(async id => await now.asks.show(id as never)));
      const before = await own();
      const twins = async () => (await now.asks.find({ keyPrefix: 'oneoff:', state: ['open'] })).rows.length;
      expect(await twins()).toBe(3);

      // the start is cut after the first request
      await f.rig.restart();
      now = f.connect();
      await now.adapter.reconcile(ids[0] as string);
      expect(await twins()).toBe(3);
      await f.rig.restart();
      now = f.connect();
      await now.adapter.sweep();
      expect(await twins()).toBe(3);
      expect(await own()).toEqual(before);

      await f.rig.restart();
      const all = await f.rig.db().read('SELECT id, state, version FROM asks ORDER BY id', []);
      now = f.connect();
      await now.adapter.sweep();
      expect(await f.rig.db().read('SELECT id, state, version FROM asks ORDER BY id', [])).toEqual(all);

      // a request that ends afterwards ends alone: the other two still stand
      await f.persist(now.records, cards[0] as AgendaId, 'delivered', ids[0]);
      await now.adapter.close('f1', cards[0] as AgendaId, 'Done');
      expect((await own()).map(each => each?.state)).toEqual(['dismissed', 'open', 'open']);
    } finally {
      await f.rig.dispose();
    }
  });

  test('topic-only partial write of an older build: the missing card comes back from producer metadata, no agenda is made, the topic stays', async () => {
    const f = await fixture();
    try {
      const first = f.connect();
      const key = inputRaiseKey(ID);
      const topic = await first.topics.createTopic(
        'vault',
        { topic: { title: card().ask, premise: card().ask, context: 'The agent says: Code:', tabs: [] }, urgency: 1 },
        { requestId: `oneoff:${oneOffHash(key)}:topic` },
        oneOffTopicKey(key),
      );
      await first.records.rememberCard({
        sessionId: 'f1',
        card: card({ generation: 0 }),
        id: 'A9999' as AgendaId,
        pending: true,
      });
      await f.persist(first.records, 'A9999' as AgendaId);
      await f.rig.restart();
      const fresh = f.connect();
      await fresh.records.history(() => true);
      await fresh.adapter.sweep();
      expect((await fresh.asks.find({ key: oneOffTopicKey(key), state: ['open'] })).rows.map(row => row.id)).toEqual([
        topic.id,
      ]);
      expect((await fresh.asks.find({ key: `oneoff:${key}`, state: ['open'] })).rows).toEqual([]);
      const current = await fresh.records.currentCard(ID);
      expect(current?.id).toBe(await openInputCard(fresh.asks, ID));
      expect((await fresh.records.history(() => true))[0]?.agendaItemId).toBe(current?.id);
    } finally {
      await f.rig.dispose();
    }
  });

  test('generation 0 closed only at its card, then generation 1 raised and restarted: old agenda closes, its topic becomes prunable, and completing generation 1 leaves no open agendas', async () => {
    const f = await fixture();
    try {
      const first = f.connect();
      const old = successful(await first.adapter.raise('f1', card()));
      await f.persist(first.records, old);
      await oldTwin(first.asks, inputRaiseKey(ID));
      await first.asks.close(old as never, { reason: 'withdrawn' }, { requestId: 'interrupted-close' });
      const current = successful(await first.adapter.raise('f1', card({ generation: 1 })));
      await f.persist(first.records, current);
      await f.rig.restart();
      const fresh = f.connect();
      await fresh.adapter.sweep();
      expect((await fresh.records.currentCard(ID))?.card.generation).toBe(1);
      const oldTopic = (await fresh.asks.find({ key: oneOffTopicKey(inputRaiseKey(ID)), state: ['open'] })).rows[0];
      expect(oldTopic).toBeDefined();
      expect((await fresh.asks.find({ key: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
      expect((await fresh.asks.find({ key: inputRaiseKey(ID, 1), state: ['open'] })).rows).toHaveLength(1);
      expect((await fresh.topics.dueTopics('2099-01-01T00:00:00.000Z', 200)).map(row => row.id)).toContain(
        oldTopic?.id as string,
      );
      expect(await fresh.topics.archiveTopic(oldTopic?.id as string, '2099-01-01T00:00:00.000Z')).toBe('archived');
      await f.persist(fresh.records, current, 'delivered');
      await fresh.adapter.close('f1', current, 'Done');
      expect((await fresh.asks.find({ keyPrefix: `oneoff:${inputRaiseKey(ID)}`, state: ['open'] })).rows).toEqual([]);
      expect((await fresh.asks.find({ keyPrefix: oneOffTopicKey(inputRaiseKey(ID)), state: ['open'] })).rows).toEqual(
        [],
      );
      // A subsequent generation still increments after a restart even if the service's in-memory former-card list reset.
      const next = successful(await fresh.adapter.raise('f1', card({ generation: 1 })));
      expect((await fresh.asks.show(next as never))?.raiseKey).toBe(inputRaiseKey(ID, 2));
    } finally {
      await f.rig.dispose();
    }
  });

  test('startup closes an orphan agenda even when no request or card survives; its topic follows normal pruning', async () => {
    const f = await fixture();
    try {
      const first = f.connect();
      const pair = await first.asks.oneOff({ key: inputRaiseKey(ID, 4), title: 'Orphan', premise: 'p', after: 'a' });
      await f.rig.restart();
      const fresh = f.connect();
      await fresh.adapter.sweep();
      expect((await fresh.asks.show(pair.agenda))?.state).toBe('dismissed');
      expect((await fresh.asks.show(pair.topic))?.state).toBe('open');
      expect((await fresh.topics.dueTopics('2099-01-01T00:00:00.000Z', 200)).map(row => row.id)).toContain(pair.topic);
    } finally {
      await f.rig.dispose();
    }
  });

  test('239 ASCII units plus emoji and every title/reason boundary remain valid and lossless; malformed original input stays refused', async () => {
    const f = await fixture();
    try {
      const { adapter, asks, records } = f.connect();
      let n = 0;
      for (const limit of [240, 2_048])
        for (const length of [limit - 1, limit, limit + 1]) {
          n += 1;
          const text = `${'a'.repeat(length - 2)}😀`;
          const id = successful(await adapter.raise('f1', card({ requestId: String(n).repeat(32), ask: text })));
          const full = await asks.show(id as never);
          expect(full?.title.isWellFormed()).toBe(true);
          expect(full?.why.isWellFormed()).toBe(true);
          expect(full?.context?.isWellFormed()).toBe(true);
          // The first line of the reason is short and well formed; the whole ask is the first line of the details, cut only past 2,048.
          expect(full?.why.split('\n')[0]?.length).toBeLessThanOrEqual(160);
          expect(full?.context?.split('\n')[0]).toBe(length <= 2_048 ? text : `${'a'.repeat(2_047)}…`);
          await adapter.close('f1', id, 'Done');
          expect(await records.currentCard(String(n).repeat(32))).toBeUndefined();
        }
      const malformed = await adapter.raise('f1', card({ ask: `${'a'.repeat(3_000)}\ud800` }));
      expect(malformed).toMatchObject({ ok: false, message: expect.stringContaining('lone surrogate') });
      const bytes = await f.rig
        .db()
        .read<{ corrupt: number }>(
          "SELECT count(*) AS corrupt FROM asks WHERE instr(hex(title), 'EFBFBD') > 0 OR instr(hex(why), 'EFBFBD') > 0",
          [],
        );
      expect(bytes).toMatchObject({ ok: true, value: [{ corrupt: 0 }] });
    } finally {
      await f.rig.dispose();
    }
  });
});
