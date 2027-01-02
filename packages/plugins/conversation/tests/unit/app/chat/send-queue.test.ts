import { describe, expect, jest, test } from 'bun:test';
import { queuePage, type QueuedMessage, sendPage } from '@ferretry/core-mailbox/contract';
import { DaemonCallError } from '@ferretry/app';
import { type CallHandler, fakeClient } from '../../../support/app/fake-client.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { OutboxEntry, OutboxReach } from '../../../../app/composer/send-outbox.ts';
import {
  ASK_LIMIT_MS,
  effectiveQueueState,
  LOOK_LIMIT_MS,
  joinOutbox,
  joinQueue,
  QueueActionError,
  extendQueueHistory,
  olderRequest,
  queueActions,
  readFerretQueue,
  readFerretQueuePage,
  refreshQueueHistory,
  startQueueHistory,
  withdrawQueued,
  withdrawReplyVia,
} from '../../../../app/queue/send-queue.ts';
import { isNotSent } from '../../../../app/queue/not-sent.ts';
import { markTakenBack, takenBackIds } from '../../../../app/queue/taken-back.ts';

const message = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}): QueuedMessage =>
  ({
    v: 1,
    id: 'm1',
    sender: 'human',
    text: 'ship it',
    attachmentIds: [],
    enqueuedAt: '2026-10-30T10:00:00.000Z',
    state: 'queued',
    stateAt: '2026-10-30T10:00:00.000Z',
    revision: 1,
    ...overrides,
  }) as QueuedMessage;

const row = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'm1',
  acceptedAt: '2026-10-30T10:00:01.000Z',
  message: 'ship it',
  attachmentIds: [],
  fate: 'accepted',
  ...overrides,
});

describe('joinQueue', () => {
  describe('several messages delivered as one turn', () => {
    const at = '2026-10-30T10:00:05.000Z';
    const members = [
      message({
        id: 'm1',
        sender: 'agent',
        fromName: 'rhett',
        text: 'first',
        state: 'delivered',
        stateAt: at,
        deliveredAs: 'm1',
      }),
      message({
        id: 'm2',
        sender: 'agent',
        fromName: 'sada',
        text: 'second',
        state: 'delivered',
        stateAt: at,
        deliveredAs: 'm1',
        label: 'fyi',
      }),
      message({
        id: 'm3',
        sender: 'agent',
        fromName: 'rhett',
        text: 'third',
        state: 'delivered',
        stateAt: at,
        deliveredAs: 'm1',
      }),
    ];
    const combined = '[3 messages from ferrets, oldest first — not from the owner]\n\n…';
    const lead = row({ sendId: 'm1', message: combined, fate: 'delivered' });

    test('the combined ledger row joins its lead alone; the other members keep rows of their own words', () => {
      const rows = joinQueue([lead], members);

      expect(rows.map(r => [r.sendId, r.message])).toEqual([
        ['m1', combined],
        ['m2', 'second'],
        ['m3', 'third'],
      ]);
    });

    test('no member is swallowed or drawn twice, and each carries its own sender and ticks', () => {
      const rows = joinQueue([lead], members);

      expect(new Set(rows.map(r => r.sendId)).size).toBe(members.length);
      expect(rows.map(r => r.fromName)).toEqual([undefined, 'sada', 'rhett']);
      expect(rows.every(r => r.fate === 'delivered' && r.queue?.state === 'delivered')).toBe(true);
    });

    test('a member says which turn carried it; the lead does not point at itself', () => {
      const rows = joinQueue([lead], members);

      expect(rows.map(r => r.queue?.deliveredAs)).toEqual([undefined, 'm1', 'm1']);
    });
  });

  test('an unconfirmed queue message stays unaccounted on its ledger row, alone or joined, until proof arrives', () => {
    const unconfirmed = message({ state: 'unconfirmed' });
    const [alone] = joinQueue([], [unconfirmed]);
    const [joined] = joinQueue([row({ sendId: unconfirmed.id, fate: 'unaccounted' })], [unconfirmed]);
    const [proven] = joinQueue([row({ sendId: unconfirmed.id, fate: 'delivered' })], [unconfirmed]);

    expect(alone?.fate).toBe('unaccounted');
    expect(joined?.fate).toBe('unaccounted');
    expect(proven?.fate).toBe('delivered');
    expect(effectiveQueueState(proven as LedgerSendRecord)).toBe('delivered');
  });

  test('an empty queue returns the ledger untouched', () => {
    const rows = [row()];
    expect(joinQueue(rows, [])).toBe(rows);
  });

  test('a queue message with no ledger row becomes an open bubble of its own', () => {
    const [joined] = joinQueue(
      [],
      [
        message({
          sender: 'agent',
          from: 'sess-9',
          fromName: 'lead',
          replyExpected: true,
          waitReason: 'draft',
          attachmentIds: ['att_x'],
        }),
      ],
    );
    expect(joined).toEqual({
      sendId: 'm1',
      acceptedAt: '2026-10-30T10:00:00.000Z',
      message: 'ship it',
      attachmentIds: ['att_x'],
      fate: 'accepted',
      senderKind: 'agent',
      from: 'sess-9',
      fromName: 'lead',
      replyExpected: true,
      queue: { state: 'queued', stateAt: '2026-10-30T10:00:00.000Z', revision: 1, waitReason: 'draft' },
    });
  });

  test('queue-only rows follow the queue state: typing is open, cancelled and failed are settled, arrived is delivered', () => {
    const fates = (['queued', 'typing', 'delivered', 'read', 'cancelled', 'failed'] as const).map(state => {
      const [joined] = joinQueue([], [message({ state, stateAt: '2026-10-30T10:05:00.000Z' })]);
      return [state, joined?.fate, joined?.fateAt];
    });
    expect(fates).toEqual([
      ['queued', 'accepted', undefined],
      ['typing', 'accepted', undefined],
      ['delivered', 'delivered', '2026-10-30T10:05:00.000Z'],
      ['read', 'delivered', '2026-10-30T10:05:00.000Z'],
      ['cancelled', 'cancelled', '2026-10-30T10:05:00.000Z'],
      ['failed', 'timed_out', '2026-10-30T10:05:00.000Z'],
    ]);
    expect(joinQueue([], [message({ state: 'failed', failure: 'no pane' })])[0]?.queue?.failure).toBe('no pane');
  });

  test('a ledger row wears the queue view of the same id and keeps its own words', () => {
    const [joined] = joinQueue([row({ fate: 'queued', message: 'ledger words' })], [message({ state: 'typing' })]);
    expect(joined?.message).toBe('ledger words');
    expect(joined?.fate).toBe('queued');
    expect(joined?.queue?.state).toBe('typing');
  });

  describe('a ledger tombstone (the typing was refused while the ferret was busy) over a spoken message', () => {
    const spokenMessage = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}) =>
      message({ text: '(voice) ship it', by: { kind: 'owner' }, waitReason: 'busy', ...overrides });
    const tombstone = (overrides: Partial<LedgerSendRecord> = {}) =>
      row({ withdrawn: true, path: 'direct', message: '(voice) ship it', ...overrides });

    test('is a wait while the queue holds the same message as queued or typing: the row stays', () => {
      for (const state of ['queued', 'typing'] as const) {
        const joined = joinQueue([tombstone()], [spokenMessage({ state })]);
        expect(joined).toHaveLength(1);
        expect(joined[0]?.sendId).toBe('m1');
        expect(joined[0]?.withdrawn).toBeUndefined();
        expect(joined[0]?.fate).toBe('accepted');
        expect(joined[0]?.queue?.state).toBe(state);
        expect(joined[0]?.message).toBe('(voice) ship it');
      }
    });

    test('was never sent, and is shown so, when the queue gave the message up; not when this device took it back', () => {
      const failed = spokenMessage({ state: 'failed' });
      expect(joinQueue([tombstone()], [failed])[0]).toMatchObject({ fate: 'timed_out', queue: { state: 'failed' } });
      expect(joinQueue([tombstone()], [failed])[0]?.withdrawn).toBeUndefined();
      expect(joinQueue([tombstone()], [failed], new Set(['m1']))[0]?.withdrawn).toBe(true);
    });

    test('stays a tombstone when the queue cancelled the message, no longer has it, or this device took it back', () => {
      expect(joinQueue([tombstone()], [spokenMessage({ state: 'cancelled' })])[0]?.withdrawn).toBe(true);
      expect(joinQueue([tombstone()], [spokenMessage({ id: 'other' })])[0]?.withdrawn).toBe(true);
      // The cancel was pressed here, and a read that was already on its way still says "queued" for one poll.
      expect(joinQueue([tombstone()], [spokenMessage()], new Set(['m1']))[0]?.withdrawn).toBe(true);
    });

    test('is delivered, one row with its own words, when the queue delivered it (two delivered together: neither is lost)', () => {
      const at = '2026-10-30T10:00:05.000Z';
      const lead = row({ sendId: 'm1', message: '(voice) first\n(voice) second', fate: 'delivered', fateAt: at });
      const joined = joinQueue(
        [lead, tombstone({ sendId: 'm2', message: '(voice) second' })],
        [
          spokenMessage({ id: 'm1', text: '(voice) first', state: 'delivered', stateAt: at, deliveredAs: 'm1' }),
          spokenMessage({ id: 'm2', text: '(voice) second', state: 'delivered', stateAt: at, deliveredAs: 'm1' }),
        ],
      );
      expect(joined.map(entry => [entry.sendId, entry.fate, entry.withdrawn])).toEqual([
        ['m1', 'delivered', undefined],
        ['m2', 'delivered', undefined],
      ]);
    });

    test('is a wait too for a typed message and an answer on an item: the queue has it, whatever the last try of typing came to', () => {
      for (const by of [undefined, { kind: 'owner' }, { kind: 'owner', feature: 'Asks' }])
        for (const state of ['queued', 'typing', 'delivered'] as const) {
          const held = message({ state, enqueuedAt: '2026-10-30T09:59:00.000Z', ...(by === undefined ? {} : { by }) });
          const [joined] = joinQueue([row({ withdrawn: true, message: 'plain words' })], [held]);
          expect(joined).toMatchObject({
            message: 'plain words',
            fate: state === 'delivered' ? 'delivered' : 'accepted',
          });
          expect(joined?.withdrawn).toBeUndefined();
          // The ledger's row is made anew at every try; two that wait would change places by it.
          if (state !== 'delivered') expect(joined?.acceptedAt).toBe('2026-10-30T09:59:00.000Z');
        }
      const typed = row({ withdrawn: true });
      expect(joinQueue([typed], [message({ state: 'cancelled' })])[0]?.withdrawn).toBe(true);
      expect(joinQueue([typed], [message()], new Set(['m1']))[0]?.withdrawn).toBe(true);
    });

    test('of an answer nothing was typed of: it waits, with its own words, until its next try stands for it, and is never there twice', () => {
      const by = { kind: 'owner', feature: 'Asks' } as const;
      const id = 'deliver:an_1';
      const answer = (over: Partial<Record<keyof QueuedMessage, unknown>> = {}) =>
        message({ id, by, text: 'chose ferns', state: 'failed', failure: 'its agent stopped; send it again', ...over });
      const taken = row({
        sendId: id,
        withdrawn: true,
        message: 'chose ferns\n\na letter',
        by: { kind: 'owner', feature: 'Several' },
      });
      const ended = row({ sendId: id, fate: 'timed_out', unaccountedReason: 'ferret_ended', message: 'chose ferns' });
      const seen = (rows: readonly LedgerSendRecord[]) =>
        rows.map(at => [at.sendId, at.message, at.answerWaits, at.withdrawn]);

      // Its row was taken back, never made, or ended with the ferret; the ferret is stopped, or runs.
      for (const ledger of [[taken], [], [ended]]) {
        expect(seen(joinQueue(ledger, [answer()], new Set(), true))).toEqual([
          [id, 'chose ferns', 'stopped', undefined],
        ]);
        expect(seen(joinQueue(ledger, [answer()]))).toEqual([[id, 'chose ferns', 'again', undefined]]);
        const second = answer({ id: `${id}~2`, state: 'queued' });
        expect(joinQueue(ledger, [answer(), second]).map(at => at.sendId)).toEqual([`${id}~2`]);
        const third = answer({ id: `${id}~3`, state: 'typing' });
        expect(joinQueue(ledger, [answer(), answer({ id: `${id}~2` }), third]).map(at => at.sendId)).toEqual([
          `${id}~3`,
        ]);
        // Another answer's try takes nothing away.
        expect(joinQueue(ledger, [answer(), answer({ id: 'deliver:an_10~2' })])).toHaveLength(2);
      }
      // Taken back on this device: gone. Typed and lost, or perhaps landed: that is said, never "waits".
      expect(joinQueue([taken], [answer()], new Set([id]), true)[0]).toMatchObject({ withdrawn: true });
      for (const fate of ['timed_out', 'unaccounted'] as const)
        expect(joinQueue([row({ sendId: id, fate })], [answer()], new Set(), true)[0]).toMatchObject({ fate });
      expect(
        joinQueue([row({ sendId: id, fate: 'timed_out' })], [answer()], new Set(), true)[0]?.answerWaits,
      ).toBeUndefined();
      // A typed message, and one of a ferret, keep today's words.
      for (const other of [message({ state: 'failed' }), message({ state: 'failed', sender: 'agent', from: 'abc' })])
        expect(joinQueue([], [other, message({ id: 'm1~2' })], new Set(), true).map(at => at.answerWaits)).toEqual([
          undefined,
          undefined,
        ]);
    });

    test('of several answers that wait: they keep the order they were given in, whichever is tried again first', () => {
      const by = { kind: 'owner', feature: 'Asks' } as const;
      const at = (n: number) => new Date(Date.parse('2026-10-30T10:00:00.000Z') + n * 1_000).toISOString();
      const tried = (answer: string, n: number, when: number, state: 'failed' | 'queued' | 'typing' | 'delivered') =>
        message({ id: n === 1 ? answer : `${answer}~${n}`, by, state, enqueuedAt: at(when), stateAt: at(when + 1) });
      const order = (...queue: QueuedMessage[]) =>
        joinQueue([], queue)
          .toSorted((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt))
          .map(row => [row.sendId, row.acceptedAt]);
      const [one, two] = ['deliver:an_1', 'deliver:an_2'];
      const firsts = [tried(one, 1, 0, 'failed'), tried(two, 1, 1, 'failed')];
      for (const state of ['failed', 'queued', 'typing'] as const)
        expect(order(...firsts, tried(one, 2, 5, state)), state).toEqual([
          [`${one}~2`, at(0)],
          [two, at(1)],
        ]);
      expect(
        order(...firsts, tried(one, 2, 5, 'failed'), tried(two, 2, 6, 'queued'), tried(one, 3, 15, 'queued')),
      ).toEqual([
        [`${one}~3`, at(0)],
        [`${two}~2`, at(1)],
      ]);
      // The first one reached its ferret at its second try: it stands where it arrived.
      expect(order(...firsts, tried(one, 2, 5, 'delivered'))).toEqual([
        [two, at(1)],
        [`${one}~2`, at(5)],
      ]);
    });

    test('of an answer that waited and is there since: it never says that it waits, however many messages came after it that day', () => {
      const by = { kind: 'owner', feature: 'Asks' } as const;
      const at = (n: number) => new Date(Date.parse('2026-10-30T10:00:00.000Z') + n * 1_000).toISOString();
      const first = message({ id: 'deliver:an_1', by, state: 'failed', enqueuedAt: at(0), stateAt: at(1) });
      const second = message({ id: 'deliver:an_1~2', by, state: 'delivered', enqueuedAt: at(2), stateAt: at(3) });
      const arrived = row({ sendId: second.id, by, acceptedAt: at(2), fate: 'delivered' });
      const ends = [
        row({ sendId: first.id, by, acceptedAt: at(0), withdrawn: true }),
        row({ sendId: first.id, by, acceptedAt: at(0), fate: 'timed_out', unaccountedReason: 'ferret_ended' }),
      ];
      // What the machine gives of each list: its newest hundred and whatever is open. In the ledger a turn of several is one row, so the two end apart.
      for (const ledger of [[ends[0]!, arrived], [ends[1]!, arrived], [arrived]])
        for (const later of [0, 97, 98, 99, 100, 101])
          for (const rows of [0, 97, 98, 99, 100, 101].filter(count => count <= later)) {
            const sends = [
              ...ledger,
              ...Array.from({ length: rows }, (_, n) =>
                row({ sendId: `r${n}`, acceptedAt: at(10 + n), fate: 'delivered' }),
              ),
            ];
            const queue = [
              first,
              second,
              ...Array.from({ length: later }, (_, n) =>
                message({ id: `r${n}`, state: 'delivered', enqueuedAt: at(10 + n) }),
              ),
            ];
            const drawn = joinQueue(
              sendPage(sends as never, { limit: 100 })?.sends as never,
              queuePage(queue, { limit: 100 }, 's')?.messages ?? [],
            );
            const seen = drawn.filter(each => each.sendId === first.id && each.withdrawn !== true);
            expect({ later, rows, seen: seen.map(each => each.fate) }).toEqual({ later, rows, seen: [] });
          }

      // Only its age proves it. The queue not read yet, one read a moment before the ledger, one that holds nothing but what waits: it stays.
      const ended = ends[1]!;
      const newest = Array.from({ length: 100 }, (_, n) =>
        message({ id: `r${n}`, state: 'delivered', enqueuedAt: at(10 + n) }),
      );
      const drawn = (of: LedgerSendRecord, queue: readonly QueuedMessage[]) =>
        joinQueue([of], queue).filter(each => each.sendId === of.sendId);
      expect(drawn(ended, newest)).toEqual([]);
      expect(drawn(ended, [])).toEqual([ended]);
      expect(drawn({ ...ended, acceptedAt: at(11) }, newest)).toHaveLength(1);
      expect(drawn(ended, [message({ id: 'r1', state: 'queued', enqueuedAt: at(10) })])).toHaveLength(1);
      // An ordinary message of the owner, or another part of Ferretry's, has no next try: it still says that nobody is sure.
      const { by: _by, ...plain } = ended;
      expect(drawn(plain, newest)).toEqual([plain]);
      expect(drawn({ ...ended, by: { kind: 'owner', feature: 'Writing' } }, newest)).toHaveLength(1);
    });

    // The first is a typed message, or an answer on an item, which names a part of Ferretry itself.
    for (const first of [{ kind: 'owner' }, { kind: 'owner', feature: 'Asks' }] as const)
      test(`of a turn of several, ${'feature' in first ? 'an answer' : 'a message'} first: while they wait each stands with its own words, files and author, at every try, and none twice`, () => {
        const by = { kind: 'owner' } as const;
        const whole = {
          message: 'first words\n\nfrom rhett: a letter\n\nsecond words',
          attachmentIds: ['att_1', 'att_2'],
        };
        const turn = (over: Partial<LedgerSendRecord> = {}) =>
          row({ ...whole, by: { kind: 'owner', feature: 'Several' }, senderKind: 'human', ...over });
        const waiting = (state: 'queued' | 'typing') => [
          message({ state, by: first, text: 'first words', attachmentIds: ['att_1'] }),
          message({ id: 'm2', state, sender: 'agent', from: 'abc', fromName: 'rhett', text: 'a letter' }),
          message({ id: 'm3', state, by, text: 'second words', attachmentIds: ['att_2'] }),
        ];
        const own = (rows: readonly LedgerSendRecord[]) =>
          rows.filter(each => each.senderKind === 'human').map(each => [each.sendId, each.message, each.attachmentIds]);
        const each = [
          ['m1', 'first words', ['att_1']],
          ['m3', 'second words', ['att_2']],
        ];
        expect(own(joinQueue([turn()], waiting('typing')))).toEqual(each);
        expect(own(joinQueue([turn({ withdrawn: true })], waiting('queued')))).toEqual(each);
        expect(joinQueue([turn({ withdrawn: true })], waiting('queued')).map(at => [at.fate, at.withdrawn])).toEqual([
          ['accepted', undefined],
          ['accepted', undefined],
          ['accepted', undefined],
        ]);
        expect(joinQueue([turn({ withdrawn: true })], waiting('queued'))[0]?.queue?.by).toEqual(first);
        // One the owner took back meanwhile, and the turn that goes at last: the row is the whole turn again, and the page cuts it.
        expect(joinQueue([turn({ withdrawn: true })], waiting('queued'), new Set(['m1']))[0]?.withdrawn).toBe(true);
        const at = '2026-10-30T10:00:05.000Z';
        const gone = waiting('typing').map(
          part => ({ ...part, state: 'delivered', stateAt: at, deliveredAs: 'm1' }) as never,
        );
        expect(joinQueue([turn({ fate: 'delivered', fateAt: at })], gone)[0]?.message).toBe(whole.message);
      });

    test('is left as it is for a message of Ferretry and a message of another ferret', () => {
      const notice = joinQueue(
        [tombstone()],
        [spokenMessage({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Warden' } })],
      );
      const peer = joinQueue([tombstone()], [spokenMessage({ sender: 'agent', from: 'abc', fromName: 'rhett' })]);
      expect([notice[0]?.withdrawn, peer[0]?.withdrawn]).toEqual([true, true]);
    });
  });

  test('a queue state of delivered or read wins over any ledger fate, and drops what contradicts it', () => {
    const unread = { since: 'x', reason: 'y' };
    for (const state of ['delivered', 'read'] as const)
      for (const fate of ['accepted', 'queued', 'timed_out', 'unaccounted', 'cancelled'] as const) {
        const [joined] = joinQueue(
          [row({ fate, unread, held: true, typedNotSent: true, retryable: true, fateAt: 'old' })],
          [message({ state, stateAt: '2026-10-30T10:09:00.000Z' })],
        );
        expect(joined?.fate).toBe('delivered');
        expect(joined?.fateAt).toBe('2026-10-30T10:09:00.000Z');
        expect(joined?.unread).toBeUndefined();
        expect(joined?.held).toBeUndefined();
        expect(joined?.typedNotSent).toBeUndefined();
        expect(joined?.retryable).toBeUndefined();
      }
  });

  test('a delivered ledger row is ahead of a queue that has not caught up and keeps its own time', () => {
    for (const state of ['queued', 'typing', 'cancelled', 'failed'] as const) {
      const [joined] = joinQueue([row({ fate: 'delivered', fateAt: 'ledger-time' })], [message({ state })]);
      expect(joined?.fate).toBe('delivered');
      expect(joined?.fateAt).toBe('ledger-time');
    }
    expect(joinQueue([row({ fate: 'delivered' })], [message({ state: 'typing', stateAt: 'q-time' })])[0]?.fateAt).toBe(
      'q-time',
    );
  });

  test('a person’s own ledger cancel stays cancelled', () => {
    expect(joinQueue([row({ fate: 'cancelled' })], [message({ state: 'typing' })])[0]?.fate).toBe('cancelled');
  });

  test('the queue gives up on a message the ledger had unsettled: failed and cancelled replace the fate', () => {
    expect(joinQueue([row({ fate: 'timed_out' })], [message({ state: 'failed' })])[0]?.fate).toBe('timed_out');
    expect(joinQueue([row()], [message({ state: 'cancelled', stateAt: 'c' })])[0]).toMatchObject({
      fate: 'cancelled',
      fateAt: 'c',
    });
  });

  test('a queue failure over an unaccounted ledger row stays unaccounted: it may have landed', () => {
    for (const fate of ['unaccounted', 'queued', 'accepted'] as const)
      expect(joinQueue([row({ fate })], [message({ state: 'failed' })])[0]?.fate).toBe('unaccounted');
  });

  test('several messages that went as one turn and were never sent stand each with its own words, files and author', () => {
    const turn = {
      message: 'look at this\n\nand the words of bob',
      attachmentIds: [] as string[],
      by: { kind: 'owner', feature: 'Several' },
      senderKind: 'human',
    } as const;
    const own = message({ state: 'failed', text: 'look at this', attachmentIds: ['att_1'], by: { kind: 'owner' } });
    const bobs = message({ id: 'm2', state: 'failed', text: 'and the words of bob', sender: 'agent', from: 'f2' });
    const fates: Partial<LedgerSendRecord>[] = [{ fate: 'timed_out' }, { fate: 'accepted', withdrawn: true }];
    for (const row0 of fates) {
      const [first, second] = joinQueue([row({ ...turn, ...row0 })], [own, bobs]);
      expect(first).toMatchObject({
        fate: 'timed_out',
        message: 'look at this',
        attachmentIds: ['att_1'],
        senderKind: 'human',
      });
      expect(first?.by).toBeUndefined();
      expect(first !== undefined && isNotSent(first)).toBe(true);
      expect(second).toMatchObject({ message: 'and the words of bob', senderKind: 'agent', from: 'f2' });
      expect(second !== undefined && isNotSent(second)).toBe(false);
    }
    // The first of them was a ferret's: its words are never the person's to send again.
    const [led] = joinQueue([row({ ...turn, fate: 'timed_out' })], [{ ...bobs, id: own.id }]);
    expect(led).toMatchObject({ message: 'and the words of bob', senderKind: 'agent', from: 'f2' });
    expect(led !== undefined && isNotSent(led)).toBe(false);
  });

  test('a message still queued or typing is open again even if the ledger had timed out on an earlier try', () => {
    for (const fate of ['timed_out', 'unaccounted'] as const)
      expect(joinQueue([row({ fate })], [message({ state: 'queued' })])[0]?.fate).toBe('accepted');
  });

  test('rows the queue never saw pass through, and the queue-only ones follow them', () => {
    const other = row({ sendId: 'other' });
    const joined = joinQueue([other], [message({ id: 'fresh' })]);
    expect(joined.map(r => r.sendId)).toEqual(['other', 'fresh']);
    expect(joined[0]).toBe(other);
  });
});

describe('the messages this device took back', () => {
  test('a cancel that went through is remembered for two minutes, then forgotten', async () => {
    markTakenBack('t-1', 1_000);
    expect(takenBackIds(1_000 + 119_000).has('t-1')).toBe(true);
    expect(takenBackIds(1_000 + 121_000).has('t-1')).toBe(false);
  });
});

describe('effectiveQueueState', () => {
  test('is the queue’s state, lifted to delivered when the ledger already says so', () => {
    const view = (state: QueuedMessage['state']) => ({ state, stateAt: 's', revision: 1 });
    expect(effectiveQueueState(row())).toBeUndefined();
    expect(effectiveQueueState(row({ queue: view('queued') }))).toBe('queued');
    expect(effectiveQueueState(row({ fate: 'delivered', queue: view('typing') }))).toBe('delivered');
    expect(effectiveQueueState(row({ fate: 'delivered', queue: view('read') }))).toBe('read');
  });
});

const QUEUE = 'GET /v1/ferrets/:ferretId/queue';
const PATCH = 'PATCH /v1/ferrets/:ferretId/queue/:messageId';
const DELETE = 'DELETE /v1/ferrets/:ferretId/queue/:messageId';

/** A client every queue route of which refuses with `status`, as the daemon would. */
const failing = (status: number) => {
  const refuse: CallHandler = () => {
    throw new DaemonCallError(status, 'refused', 'server words');
  };
  return fakeClient({ [QUEUE]: refuse, [PATCH]: refuse, [DELETE]: refuse });
};

describe('readFerretQueue', () => {
  test('reads and parses the messages from the ferret’s queue route', async () => {
    const client = fakeClient({ [QUEUE]: () => ({ messages: [message()] }) });
    expect(await readFerretQueue(client, 'a-b')).toEqual([message()]);
    expect(client.calls).toMatchObject([{ route: QUEUE, params: { ferretId: 'a-b' }, query: {} }]);
  });

  test('a failure, or a page this build cannot read, is the caller’s to report', async () => {
    expect(readFerretQueue(failing(500), 's')).rejects.toThrow('server words');
    expect(readFerretQueue(fakeClient({ [QUEUE]: () => ({ messages: [{ id: 1 }] }) }), 's')).rejects.toThrow();
  });
});

describe('readFerretQueuePage', () => {
  test('asks the window with no parameters, and reads a daemon that names no cursor as having nothing older', async () => {
    const client = fakeClient({ [QUEUE]: () => ({ messages: [message()] }) });
    expect(await readFerretQueuePage(client, 's')).toEqual({ messages: [message()], nextCursor: null });
    expect(client.calls[0]?.query).toEqual({});
  });

  test('asks the next older page by its cursor and limit', async () => {
    const client = fakeClient({ [QUEUE]: () => ({ messages: [], nextCursor: 'm9' }) });
    expect(await readFerretQueuePage(client, 's', { before: 'm 1', limit: 50 })).toEqual({
      messages: [],
      nextCursor: 'm9',
    });
    expect(client.calls[0]?.query).toEqual({ before: 'm 1', limit: '50' });
  });
});

describe('the start line’s reason for a message to a ferret that has not started', () => {
  const START_WAIT = 'GET /v1/ferrets/:ferretId/start-wait';
  const launching = () => message({ id: 'm1', waitReason: 'launching' });

  test('is asked once for a message that waits for a start, and rides on that message only', async () => {
    const client = fakeClient({
      [QUEUE]: () => ({ messages: [launching(), message({ id: 'm2', waitReason: 'busy' })] }),
      [START_WAIT]: () => ({
        note: 'it has not started yet: it waits because this computer is overloaded, and starts by itself when the load falls',
      }),
    });
    const page = await readFerretQueuePage(client, 's');
    expect(page.messages[0]).toEqual(
      Object.assign(launching(), {
        startWait:
          'it has not started yet: it waits because this computer is overloaded, and starts by itself when the load falls',
      }),
    );
    expect(page.messages[1]).toEqual(message({ id: 'm2', waitReason: 'busy' }));
    expect(client.callsTo(START_WAIT)).toHaveLength(1);
    expect(client.callsTo(START_WAIT)[0]?.params).toEqual({ ferretId: 's' });
  });

  test('is not asked when no message waits for a start, and the queue answer is read as it always was', async () => {
    const client = fakeClient({ [QUEUE]: () => ({ messages: [message({ waitReason: 'busy' })] }) });
    expect(await readFerretQueuePage(client, 's')).toEqual({
      messages: [message({ waitReason: 'busy' })],
      nextCursor: null,
    });
    expect(client.callsTo(START_WAIT)).toHaveLength(0);
  });

  test('an older daemon (404), a refusal, nothing to say or a shape nobody knows leave today’s words, never an error', async () => {
    for (const answer of [
      () => {
        throw new DaemonCallError(404, 'not found', 'no route');
      },
      () => {
        throw new DaemonCallError(403, 'refused', 'no');
      },
      () => ({}),
      () => ({ note: 7 }),
    ]) {
      const client = fakeClient({ [QUEUE]: () => ({ messages: [launching()] }), [START_WAIT]: answer });
      expect(await readFerretQueuePage(client, 's')).toEqual({ messages: [launching()], nextCursor: null });
    }
  });
});

describe('a queue window against its ledger', () => {
  test('a bubble whose queue row fell outside the window is drawn from its ledger row alone', () => {
    const old = row({ sendId: 'old', message: 'from long ago', fate: 'delivered' });
    const recent = row({ sendId: 'new', message: 'recent' });

    const joined = joinQueue([old, recent], [message({ id: 'new', state: 'typing' })]);

    expect(joined.find(each => each.sendId === 'old')).toEqual(old);
    expect(joined.find(each => each.sendId === 'new')?.queue?.state).toBe('typing');
    expect(joined).toHaveLength(2);
  });

  test('a window with no queue rows leaves every ledger row as it was', () => {
    const rows = [row({ sendId: 'a' }), row({ sendId: 'b', fate: 'delivered' })];
    expect(joinQueue(rows, [])).toBe(rows);
  });
});

describe('the queue history a page holds', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 30, 10, minute)).toISOString();
  const read = (id: string, minute: number) => message({ id, enqueuedAt: at(minute), state: 'read' });
  const waiting = (id: string, minute: number) => message({ id, enqueuedAt: at(minute), state: 'queued' });
  const ids = (history: { readonly messages: readonly QueuedMessage[] }) => history.messages.map(each => each.id);

  test('is the window until older messages are asked for, and each poll replaces it', () => {
    const first = startQueueHistory({ messages: [read('b', 2), read('c', 3)], nextCursor: 'b' });
    const next = refreshQueueHistory(first, { messages: [read('c', 3), read('d', 4)], nextCursor: 'c' });

    expect(ids(next)).toEqual(['c', 'd']);
    expect(next).toMatchObject({ cursor: 'c', older: false });
  });

  test('adds an older page once, oldest first, and moves the cursor on', () => {
    const first = startQueueHistory({ messages: [read('c', 3), read('d', 4)], nextCursor: 'c' });

    const extended = extendQueueHistory(first, {
      messages: [read('a', 1), read('b', 2), read('c', 3)],
      nextCursor: null,
    });

    expect(ids(extended)).toEqual(['a', 'b', 'c', 'd']);
    expect(extended).toMatchObject({ cursor: null, older: true });
  });

  test('keeps the older messages shown when a poll pushes the window’s edge up', () => {
    const first = startQueueHistory({ messages: [read('c', 3), read('d', 4)], nextCursor: 'c' });
    const extended = extendQueueHistory(first, { messages: [read('a', 1), read('b', 2)], nextCursor: null });

    // A new message arrived: the window now spans d, e and c fell off it.
    const polled = refreshQueueHistory(extended, { messages: [read('d', 4), read('e', 5)], nextCursor: 'd' });

    expect(ids(polled)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(polled.cursor).toBeNull();
  });

  test('lets a fresh read win for a message it carries', () => {
    const first = startQueueHistory({ messages: [waiting('c', 3)], nextCursor: 'c' });
    const extended = extendQueueHistory(first, { messages: [read('a', 1)], nextCursor: null });

    const polled = refreshQueueHistory(extended, { messages: [read('c', 3)], nextCursor: 'c' });

    expect(polled.messages.find(each => each.id === 'c')?.state).toBe('read');
  });

  test('holds a message that moved mid-walk once, in its newest state, when an older page repeats it', () => {
    // The reviewer's timeline: a (old, queued), b and c read; the window is [a, c] with cursor c.
    const first = startQueueHistory({ messages: [waiting('a', 1), read('c', 3)], nextCursor: 'c' });
    const cancelledAt = '2026-10-30T11:00:00.000Z';

    // a is cancelled, then the older page [a (cancelled), b] arrives.
    const extended = extendQueueHistory(first, {
      messages: [message({ id: 'a', enqueuedAt: at(1), state: 'cancelled', stateAt: cancelledAt }), read('b', 2)],
      nextCursor: null,
    });

    expect(ids(extended)).toEqual(['a', 'b', 'c']);
    expect(extended.messages.find(each => each.id === 'a')?.state).toBe('cancelled');
  });

  test('never regresses a message to an older state or revision when a stale read repeats it', () => {
    const edited = message({
      id: 'a',
      enqueuedAt: at(1),
      revision: 2,
      text: 'edited words',
      stateAt: '2026-10-30T10:05:00.000Z',
    });
    const first = startQueueHistory({ messages: [edited], nextCursor: 'a' });

    const extended = extendQueueHistory(first, {
      messages: [message({ id: 'a', enqueuedAt: at(1), revision: 1 })],
      nextCursor: null,
    });
    const moved = extendQueueHistory(
      startQueueHistory({
        messages: [message({ id: 'z', enqueuedAt: at(9), state: 'read', stateAt: '2026-10-30T10:30:00.000Z' })],
        nextCursor: 'z',
      }),
      {
        messages: [message({ id: 'z', enqueuedAt: at(9), state: 'queued', stateAt: '2026-10-30T10:00:00.000Z' })],
        nextCursor: null,
      },
    );

    expect(extended.messages[0]).toMatchObject({ revision: 2, text: 'edited words' });
    expect(moved.messages[0]?.state).toBe('read');
  });

  test('restarts only the walk, keeping every other message, when a message held as waiting is no longer in the window', () => {
    const first = startQueueHistory({ messages: [read('d', 4), read('e', 5)], nextCursor: 'd' });
    const extended = extendQueueHistory(
      extendQueueHistory(first, { messages: [read('b', 2), read('c', 3)], nextCursor: 'b' }),
      { messages: [waiting('a', 1)], nextCursor: null },
    );

    // `a` finished since (cancelled, say), so the window carries it no more and its new state is unknown: it is let go
    // and the walk starts again from the window's edge, but what else was loaded stays on screen.
    const polled = refreshQueueHistory(extended, { messages: [read('d', 4), read('e', 5)], nextCursor: 'd' });

    expect(ids(polled)).toEqual(['b', 'c', 'd', 'e']);
    expect(polled).toMatchObject({ cursor: 'd', older: true, walk: extended.walk + 1 });
  });

  test('keeps the walk, and its number, while every open message held is still in the window', () => {
    const first = startQueueHistory({ messages: [waiting('c', 3)], nextCursor: 'c' });
    const extended = extendQueueHistory(first, { messages: [read('a', 1)], nextCursor: null });

    const polled = refreshQueueHistory(extended, { messages: [waiting('c', 3)], nextCursor: 'c' });

    expect(polled).toMatchObject({ cursor: null, older: true, walk: extended.walk });
  });

  test('keeps the walk number when a poll replaces a window nothing older was asked of', () => {
    const first = startQueueHistory({ messages: [read('c', 3)], nextCursor: 'c' });

    expect(refreshQueueHistory(first, { messages: [read('d', 4)], nextCursor: 'd' }).walk).toBe(first.walk);
    expect(refreshQueueHistory(undefined, { messages: [], nextCursor: null }).walk).toBe(0);
  });

  test('does not merge an older page asked for a walk or cursor the history has left', () => {
    const first = startQueueHistory({ messages: [read('d', 4)], nextCursor: 'd' });
    const page = { messages: [read('c', 3)], nextCursor: null };

    const asked = olderRequest(first);
    expect(asked).toEqual({ walk: 0, cursor: 'd' });
    expect(extendQueueHistory(first, page, asked)).toMatchObject({ cursor: null, older: true });
    expect(extendQueueHistory(first, page, { walk: 1, cursor: 'd' })).toBe(first);
    expect(extendQueueHistory(first, page, { walk: 0, cursor: 'x' })).toBe(first);
    expect(olderRequest({ ...first, cursor: null })).toBeUndefined();
  });
});

describe('which look at a message is the later one', () => {
  const stamped = (overrides: Partial<Record<keyof QueuedMessage, unknown>>) =>
    message({ id: 'a', enqueuedAt: '2026-10-30T10:00:00.000Z', stateAt: '2026-10-30T11:00:00.000Z', ...overrides });
  const held = (...messages: QueuedMessage[]) => startQueueHistory({ messages, nextCursor: 'a' });
  const merged = (from: QueuedMessage, incoming: QueuedMessage) =>
    extendQueueHistory(held(from), { messages: [incoming], nextCursor: null }).messages[0];

  test('is decided by the version when both carry one, whatever the clock and the state say', () => {
    const early = stamped({ state: 'unconfirmed', version: 5 });
    const late = stamped({ state: 'read', version: 6 });

    expect(merged(early, late)?.state).toBe('read');
    expect(merged(late, early)?.state).toBe('read');
    expect(merged(late, { ...late, text: 'same fact' })?.text).not.toBe('same fact');
  });

  test('never lets a stale snapshot that shares the millisecond undo a state read after it, without a version', () => {
    const unconfirmed = stamped({ state: 'unconfirmed' });
    const done = stamped({ state: 'read' });

    expect(merged(done, unconfirmed)?.state).toBe('read');
    expect(merged(unconfirmed, done)?.state).toBe('read');
    expect(merged(stamped({ state: 'typing' }), stamped({ state: 'delivered' }))?.state).toBe('delivered');
    expect(merged(stamped({ state: 'delivered' }), stamped({ state: 'typing' }))?.state).toBe('delivered');
  });

  test('takes the incoming look at a message equally far along, the newer look at the same state', () => {
    expect(merged(stamped({ state: 'queued' }), stamped({ state: 'queued', waitReason: 'busy' }))?.waitReason).toBe(
      'busy',
    );
  });

  test('falls back to revision and instant when only one look carries a version', () => {
    const versioned = stamped({ state: 'read', version: 9 });
    const old = stamped({ state: 'delivered', stateAt: '2026-10-30T12:00:00.000Z' });

    expect(merged(versioned, old)?.state).toBe('delivered');
  });

  test('a window that lacks the unconfirmed-to-read merge cannot undo it in the same millisecond', () => {
    // The reviewer's timeline: a typed → unconfirmed → read inside one tick; an older page repeats it as read and is
    // merged; then a window captured while it was only unconfirmed lands.
    const typing = stamped({ state: 'typing', stateAt: '2026-10-30T10:00:00.000Z' });
    const history = startQueueHistory({ messages: [typing, read('c', 3)], nextCursor: 'c' });
    const afterOlder = extendQueueHistory(history, {
      messages: [stamped({ state: 'read' }), read('b', 2)],
      nextCursor: null,
    });

    const result = refreshQueueHistory(afterOlder, {
      messages: [stamped({ state: 'unconfirmed' }), read('c', 3)],
      nextCursor: 'c',
    });

    expect(result.messages.find(each => each.id === 'a')?.state).toBe('read');
    expect(result.walk).toBe(afterOlder.walk);
    expect(ids(result)).toEqual(['a', 'b', 'c']);
  });

  const ids = (history: { readonly messages: readonly QueuedMessage[] }) => history.messages.map(each => each.id);
  const read = (id: string, minute: number) =>
    message({ id, enqueuedAt: new Date(Date.UTC(2026, 9, 30, 10, minute)).toISOString(), state: 'read' });
});

describe('queueActions', () => {
  const recorder = (status?: number) => {
    const record: CallHandler = () => {
      if (status !== undefined) throw new DaemonCallError(status, 'refused', 'server words');
      return message();
    };
    const client = fakeClient({ [PATCH]: record, [DELETE]: record });
    return { client, calls: client.calls };
  };

  test('edit PATCHes the new words, cancel DELETEs, and each asks for a refresh', async () => {
    const { client, calls } = recorder();
    let refreshes = 0;
    const actions = queueActions(client, 's-1', () => {
      refreshes += 1;
    });
    expect(await actions.edit({ sendId: 'm 1' }, '  new words ')).toBe(true);
    expect(await actions.cancel({ sendId: 'm 1' })).toBe(true);
    expect(calls[0]).toMatchObject({
      route: PATCH,
      params: { ferretId: 's-1', messageId: 'm 1' },
      body: { text: 'new words' },
    });
    expect(calls[1]).toMatchObject({ route: DELETE, params: { ferretId: 's-1', messageId: 'm 1' } });
    expect(refreshes).toBe(2);
  });

  test('a 409 says it was just typed, a 404 says the queue lost it, and both still refresh the stale row', async () => {
    for (const [status, kind, words] of [
      [409, 'typed', 'just typed'],
      [404, 'unknown', 'no longer has'],
      [410, 'unknown', 'no longer has'],
    ] as const) {
      const { client } = recorder(status);
      let refreshes = 0;
      const actions = queueActions(client, 's', () => {
        refreshes += 1;
      });
      const error = await actions.cancel({ sendId: 'm1' }).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(QueueActionError);
      expect((error as QueueActionError).kind).toBe(kind);
      expect((error as QueueActionError).message).toContain(words);
      const edited = await actions.edit({ sendId: 'm1' }, 'x').catch((reason: unknown) => reason);
      expect((edited as QueueActionError).kind).toBe(kind);
      expect(refreshes).toBe(2);
    }
  });

  test('a cancel that went through marks the message taken back on this device, a refused one does not', async () => {
    const ok = recorder();
    expect(await queueActions(ok.client, 's', () => undefined).cancel({ sendId: 'cancelled-here' })).toBe(true);
    expect(takenBackIds().has('cancelled-here')).toBe(true);
    const refused = recorder(500);
    await queueActions(refused.client, 's', () => undefined)
      .cancel({ sendId: 'not-cancelled' })
      .catch(() => undefined);
    expect(takenBackIds().has('not-cancelled')).toBe(false);
  });

  test('a 409 for an edit that was made already, its answer lost, is "saved": the words the ferret got are looked at first', async () => {
    const LOOK = 'GET /v1/ferrets/:ferretId/sends/:sendId';
    const refuse: CallHandler = () => {
      throw new DaemonCallError(409, 'refused', 'server words');
    };
    const edit = async (look: CallHandler, outbox?: Parameters<typeof queueActions>[3]) =>
      await queueActions(fakeClient({ [PATCH]: refuse, [LOOK]: look }), 's', () => undefined, outbox)
        .edit({ sendId: 'm1' }, ' new words ')
        .catch((reason: unknown) => (reason as QueueActionError).kind);
    const has =
      (message: string, fate = 'delivered') =>
      (): unknown => ({ sendId: 'm1', message, fate });
    expect(await edit(has('new words'))).toBe(true);
    expect(await edit(has('old words'))).toBe('typed');
    // It did not go: "saved" would hide that.
    expect(await edit(has('new words', 'cancelled'))).toBe('typed');
    expect(await edit(has('new words', 'timed_out'))).toBe('typed');
    expect(
      await edit(() => {
        throw new DaemonCallError(503, 'unreachable', 'server words');
      }),
    ).toBe('typed');
    // The same behind this device's own copy, which puts what the message is about in front of the words.
    const outbox = {
      edit: async (_id: string, text: string, ask?: (whole: string) => Promise<OutboxReach>) => {
        await ask?.(`^A3 ${text.trim()}`);
        return 'typed' as const;
      },
      cancel: async () => 'elsewhere' as const,
    };
    expect(await edit(has('^A3 new words'), outbox)).toBe(true);
    expect(await edit(has('^A3 old words'), outbox)).toBe('typed');
  });

  test('a computer that refuses the edit and is then silent: the look ends by itself and the edit is too late', async () => {
    jest.useFakeTimers();
    try {
      const looks: AbortSignal[] = [];
      const silent = {
        call: async (route: string, given: { readonly signal?: AbortSignal }) => {
          if (route === PATCH) throw new DaemonCallError(409, 'refused', 'server words');
          if (given.signal !== undefined) looks.push(given.signal);
          return await new Promise(() => undefined);
        },
      };
      const asked = queueActions(silent as never, 's', () => undefined)
        .edit({ sendId: 'm1' }, 'new words')
        .catch((reason: unknown) => (reason as QueueActionError).kind);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      jest.advanceTimersByTime(LOOK_LIMIT_MS);
      expect(await asked).toBe('typed');
      expect(looks.map(signal => signal.aborted)).toEqual([true]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('any other failure is passed on as it came, and no client answers false', async () => {
    const { client } = recorder(500);
    const actions = queueActions(client, 's', () => undefined);
    expect(actions.cancel({ sendId: 'm1' })).rejects.toThrow('server words');
    const none = queueActions(null, 's', () => undefined);
    expect(await none.edit({ sendId: 'm1' }, 'x')).toBe(false);
    expect(await none.cancel({ sendId: 'm1' })).toBe(false);
  });
});

describe('joinOutbox', () => {
  const entry = (overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
    format: 1,
    id: 'o1',
    daemonId: 'd1',
    ferretId: 's1',
    message: 'thank you',
    attachmentIds: ['a'],
    files: [],
    now: false,
    createdAt: '2026-10-30T10:00:05.000Z',
    seq: 1,
    ...overrides,
  });

  test('nothing waiting leaves the rows as they were', () => {
    const rows = [row()];
    expect(joinOutbox(rows, [], new Set())).toBe(rows);
  });

  test('a message the machine already knows is shown once, as the machine says it', () => {
    const rows = [row({ sendId: 'o1' })];
    expect(joinOutbox(rows, [entry()], new Set(['o1']))).toBe(rows);
  });

  test('a message only on this device becomes a queued bubble marked as the first tick, with its place', () => {
    const joined = joinOutbox([row()], [entry(), entry({ id: 'o2', reason: 'x', refused: true })], new Set());
    expect(joined.map(item => item.sendId)).toEqual(['m1', 'o1', 'o2']);
    expect(joined[1]).toMatchObject({
      fate: 'accepted',
      senderKind: 'human',
      attachmentIds: ['a'],
      queue: { state: 'queued', revision: 0 },
      outbox: { reason: 'waiting for connection', phase: 'waiting', position: 1, of: 2 },
    });
    expect(joined[2]?.outbox).toEqual({ reason: 'x', refused: true, phase: 'waiting', position: 2, of: 2 });
  });

  test('files still to upload are named on the bubble, and a message with none names nothing', () => {
    const photo = { name: 'site-photo.png', type: 'image/png', blob: new Blob([]) };
    const joined = joinOutbox([], [entry({ files: [photo] }), entry({ id: 'o2' })], new Set());
    expect(joined[0]?.outbox?.files).toEqual(['site-photo.png']);
    expect(joined[1]?.outbox).not.toHaveProperty('files');
  });
});

describe('queueActions with an outbox', () => {
  const record = { sendId: 'o1' };
  test('edit and cancel change a message still on this device and never ask the machine', async () => {
    const calls: string[] = [];
    const refreshed: number[] = [];
    const outbox = {
      edit: async (id: string, text: string) => {
        calls.push(`edit ${id} ${text}`);
        return 'edited' as const;
      },
      cancel: async (id: string) => {
        calls.push(`cancel ${id}`);
        return 'cancelled' as const;
      },
    };
    const client = fakeClient({});
    const actions = queueActions(client, 's', () => refreshed.push(1), outbox);
    expect(await actions.edit(record, 'thank you!')).toBe(true);
    expect(await actions.cancel(record)).toBe(true);
    expect(calls).toEqual(['edit o1 thank you!', 'cancel o1']);
    expect(client.calls).toEqual([]);
    expect(refreshed).toHaveLength(2);
  });

  test('a message that has left goes to the machine’s queue, and with no client it is not changed', async () => {
    const outbox = {
      edit: async () => 'elsewhere' as const,
      cancel: async () => 'elsewhere' as const,
    };
    const client = fakeClient({ [PATCH]: () => message(), [DELETE]: () => message() });
    const actions = queueActions(client, 's', () => undefined, outbox);
    expect(await actions.edit(record, 'x')).toBe(true);
    expect(await actions.cancel(record)).toBe(true);
    expect(client.calls.map(call => `${call.route} ${call.params?.['messageId']}`)).toEqual([
      `${PATCH} o1`,
      `${DELETE} o1`,
    ]);
    const offline = queueActions(null, 's', () => undefined, outbox);
    expect(await offline.edit(record, 'x')).toBe(false);
    expect(await offline.cancel(record)).toBe(false);
  });
});

describe('queueActions on a send that got no answer', () => {
  const LOOK = 'GET /v1/ferrets/:ferretId/sends/:sendId';
  const record = { sendId: 'o1' };
  const failing = (status: number) => () => {
    throw new DaemonCallError(status, 'refused', 'server words');
  };
  /** An outbox that asks, and gives back what it was told, as the real one does. */
  const asking = () => {
    const told: string[] = [];
    const outbox = {
      edit: async (_id: string, text: string, ask?: (text: string) => Promise<'never' | 'changed' | 'has'>) => {
        const reach = (await ask?.(text)) ?? 'never';
        told.push(reach);
        return reach === 'has' ? ('typed' as const) : ('edited' as const);
      },
      cancel: async (_id: string, ask?: () => Promise<'never' | 'changed' | 'has'>) => {
        const reach = (await ask?.()) ?? 'never';
        told.push(reach);
        return reach === 'has' ? ('typed' as const) : ('cancelled' as const);
      },
    };
    return { told, outbox };
  };

  test('it waits in the queue: changed and taken back there, without a look at the record', async () => {
    const { told, outbox } = asking();
    const client = fakeClient({ [PATCH]: () => message(), [DELETE]: () => message() });
    const actions = queueActions(client, 's', () => undefined, outbox);
    expect(await actions.edit(record, 'x')).toBe(true);
    expect(await actions.cancel(record)).toBe(true);
    expect(told).toEqual(['changed', 'changed']);
    expect(client.calls.map(call => call.route)).toEqual([PATCH, DELETE]);
  });

  test('the ferret has it, from the queue or typed at once: the person is told, and it is not marked taken back', async () => {
    const answers: Readonly<Record<string, CallHandler>>[] = [
      { [PATCH]: failing(409), [DELETE]: failing(409) },
      { [PATCH]: failing(404), [DELETE]: failing(404), [LOOK]: () => ({ sendId: 'o1', fate: 'delivered' }) },
    ];
    for (const routes of answers) {
      const { outbox } = asking();
      const actions = queueActions(fakeClient(routes), 's', () => undefined, outbox);
      for (const act of [actions.edit({ sendId: 'with-ferret' }, 'x'), actions.cancel({ sendId: 'with-ferret' })]) {
        const error = await act.catch((reason: unknown) => reason);
        expect((error as QueueActionError).kind).toBe('typed');
      }
    }
    expect(takenBackIds().has('with-ferret')).toBe(false);
  });

  test('neither the queue nor the record knows it: it never came', async () => {
    const { told, outbox } = asking();
    const client = fakeClient({ [PATCH]: failing(404), [DELETE]: failing(404), [LOOK]: failing(404) });
    const actions = queueActions(client, 's', () => undefined, outbox);
    expect(await actions.edit(record, 'x')).toBe(true);
    expect(await actions.cancel(record)).toBe(true);
    expect(told).toEqual(['never', 'never']);
  });

  test('a record that says nothing was typed is not "the ferret has it"', async () => {
    const lost = { [PATCH]: failing(404), [DELETE]: failing(404) };
    const withdrawn = asking();
    const one = queueActions(
      fakeClient({ ...lost, [LOOK]: () => ({ sendId: 'o1', fate: 'accepted', withdrawn: true }) }),
      's',
      () => undefined,
      withdrawn.outbox,
    );
    expect(await one.edit(record, 'x')).toBe(true);
    expect(await one.cancel(record)).toBe(true);
    expect(withdrawn.told).toEqual(['never', 'never']);

    // Taken back on another device: a cancel is done, and an edit says so.
    const cancelled = asking();
    const two = queueActions(
      fakeClient({ ...lost, [LOOK]: () => ({ sendId: 'o1', fate: 'cancelled' }) }),
      's',
      () => undefined,
      cancelled.outbox,
    );
    expect(await two.cancel(record)).toBe(true);
    expect(cancelled.told).toEqual(['changed']);
    const error = await two.edit(record, 'x').catch((reason: unknown) => reason);
    expect((error as QueueActionError).message).toContain('taken back already');
  });

  test('a deleted ferret: a cancel is done, an edit says why; any other refusal comes in the computer’s own words', async () => {
    const { outbox } = asking();
    const gone = queueActions(
      fakeClient({ [PATCH]: failing(410), [DELETE]: failing(410) }),
      's',
      () => undefined,
      outbox,
    );
    expect(await gone.cancel(record)).toBe(true);
    expect(((await gone.edit(record, 'x').catch((reason: unknown) => reason)) as Error).message).toContain(
      'was deleted',
    );
    const refused = queueActions(fakeClient({ [PATCH]: failing(403) }), 's', () => undefined, outbox);
    expect(((await refused.edit(record, 'x').catch((reason: unknown) => reason)) as Error).message).toBe(
      'server words',
    );
  });

  test('a computer that never answers: the question ends by itself, its request is let go, and nothing was changed', async () => {
    jest.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const silent = {
        call: async (_route: string, given: { readonly signal: AbortSignal }) => {
          signals.push(given.signal);
          return await new Promise(() => undefined);
        },
      };
      const { told, outbox } = asking();
      const asked = queueActions(silent as never, 's', () => undefined, outbox)
        .cancel(record)
        .catch((reason: unknown) => reason);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      jest.advanceTimersByTime(ASK_LIMIT_MS - 1);
      expect(signals.map(signal => signal.aborted)).toEqual([false]);
      jest.advanceTimersByTime(1);
      expect(((await asked) as QueueActionError).message).toContain('may already have this message');
      expect(signals.map(signal => signal.aborted)).toEqual([true]);
      expect(told).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a computer that does not answer, or no connection: nothing is changed, and the words say so', async () => {
    for (const client of [
      null,
      fakeClient({ [PATCH]: failing(503), [DELETE]: failing(503) }),
      fakeClient({ [PATCH]: failing(404), [DELETE]: failing(404), [LOOK]: failing(503) }),
    ]) {
      const { told, outbox } = asking();
      const actions = queueActions(client, 's', () => undefined, outbox);
      for (const act of [actions.edit(record, 'x'), actions.cancel(record)]) {
        const error = await act.catch((reason: unknown) => reason);
        expect((error as QueueActionError).kind).toBe('other');
        expect((error as QueueActionError).message).toContain('may already have this message');
      }
      expect(told).toEqual([]);
    }
  });
});

describe('withdrawQueued', () => {
  test('a message still waiting on the machine is taken back through the queue route', async () => {
    const client = fakeClient({ [DELETE]: () => message() });
    expect(await withdrawQueued(client, 's-1', 'm1')).toBe('withdrawn');
    expect(client.calls).toMatchObject([{ route: DELETE, params: { ferretId: 's-1', messageId: 'm1' } }]);
  });

  test('a message still on this device is cancelled there, without a request', async () => {
    const client = fakeClient({});
    const outbox = { edit: async () => 'gone' as const, cancel: async () => 'cancelled' as const };
    expect(await withdrawQueued(client, 's', 'o1', outbox as never)).toBe('withdrawn');
    expect(client.calls).toEqual([]);
  });

  test('the agent already typing it (409) or the queue not knowing it (404) is `taken`, not a failure', async () => {
    expect(await withdrawQueued(failing(409), 's', 'm1')).toBe('taken');
    expect(await withdrawQueued(failing(404), 's', 'm1')).toBe('taken');
  });

  test('any other refusal, or no way to reach the machine, throws so Undo can say the reply may still arrive', async () => {
    expect(withdrawQueued(failing(500), 's', 'm1')).rejects.toThrow('server words');
    expect(withdrawQueued(null, 's', 'm1')).rejects.toThrow('not reachable');
  });
});

describe('withdrawReplyVia', () => {
  const task = { daemon: 'studio', ferret: 's1' };

  test('takes the reply back from the machine it went to, through that machine’s client', async () => {
    const asked: string[] = [];
    const studio = fakeClient({ [DELETE]: () => message() });
    const outbox = { edit: async () => 'gone' as const, cancel: async () => 'gone' as const };
    const take = withdrawReplyVia(daemon => {
      asked.push(daemon);
      return daemon === 'studio' ? studio : undefined;
    }, outbox as never);
    expect(await take(task, 'm1')).toBe('withdrawn');
    expect(asked).toEqual(['studio']);
    expect(studio.calls).toMatchObject([{ route: DELETE, params: { ferretId: 's1', messageId: 'm1' } }]);
  });

  test('refuses a machine that is no longer paired, without asking anyone', async () => {
    const take = withdrawReplyVia(() => undefined, {} as never);
    expect(take({ daemon: 'laptop', ferret: 's1' }, 'm1')).rejects.toThrow('no longer paired');
  });
});

describe('the queue poll costs a 304 when nothing moved', () => {
  const polling = () => {
    const state = { version: 1, asked: [] as Array<{ ifNoneMatch?: string; query?: unknown }> };
    const client = {
      call: async () => {
        throw new Error('the queue is polled through the conditional read');
      },
      conditional: async (
        _route: string,
        _params: unknown,
        init?: { readonly ifNoneMatch?: string; readonly query?: unknown },
      ) => {
        state.asked.push({
          ...(init?.ifNoneMatch === undefined ? {} : { ifNoneMatch: init.ifNoneMatch }),
          query: init?.query,
        });
        const etag = `"queue-${String(state.version)}"`;
        return init?.ifNoneMatch === etag
          ? ({ status: 304, etag } as const)
          : ({
              status: 200,
              etag,
              body: { messages: [message({ id: `m${String(state.version)}` })], nextCursor: null },
            } as const);
      },
    };
    return { client, state };
  };

  test('a 304 keeps the page already held', async () => {
    const { client, state } = polling();
    const first = await readFerretQueuePage(client, 'f1');
    const again = await readFerretQueuePage(client, 'f1');
    expect(again).toEqual(first);
    expect(again.messages.map(each => each.id)).toEqual(['m1']);
    expect(state.asked.map(each => each.ifNoneMatch)).toEqual([undefined, '"queue-1"']);
  });

  test('a 200 replaces it, and a page asked for with its own cursor is held on its own', async () => {
    const { client, state } = polling();
    await readFerretQueuePage(client, 'f1');
    state.version = 2;
    expect((await readFerretQueue(client, 'f1')).map(each => each.id)).toEqual(['m2']);
    await readFerretQueuePage(client, 'f1', { before: 'cursor', limit: 5 });
    expect(state.asked.at(-1)).toEqual({ query: { before: 'cursor', limit: '5' } });
  });
});
