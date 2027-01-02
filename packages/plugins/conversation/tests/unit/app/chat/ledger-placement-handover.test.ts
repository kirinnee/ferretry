import { describe, expect, test } from 'bun:test';
import {
  carriedNoteId,
  parseHandoffPointer,
  queuedMessageInstruction,
  turnFileInstruction,
} from '@ferretry/core-mailbox/contract';
import { conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { withItsLine } from '@ferretry/core-mailbox/contract';
import { timedRow } from '../../../support/chat-log-rows.ts';
import {
  handedOverDraft,
  isOwnSend,
  LANDING_GRACE_MS,
  placeLedgerRows,
  sendRowId,
} from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const T0 = Date.parse('2026-10-21T09:00:00.000Z');
const iso = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();

const send = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'send-1',
  acceptedAt: iso(0),
  message: 'ship it',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});

const user = (id: string, text: string, atOffset?: number, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id,
  kind: 'user',
  text,
  ...(atOffset === undefined ? {} : { at: T0 + atOffset }),
  ...extra,
});

/** What the reader sees: each row's id and the send it wears, if any. */
const shape = (rows: readonly TranscriptEntry[]) =>
  rows.map(row => ({ id: row.id, kind: row.kind, send: row.send?.sendId ?? row.ledger?.sendId }));

describe('a note of Ferretry’s that goes with the next message', () => {
  const note = (by: LedgerSendRecord['by']): LedgerSendRecord =>
    send({
      sendId: carriedNoteId('agenda-mode-f1', iso(0)),
      message: 'Agenda is OFF for you.',
      fate: 'delivered',
      // Just confirmed, so an ordinary send of this moment is drawn (`LANDING_GRACE_MS`).
      fateAt: iso(0),
      by,
    });

  test('is no row of its own in the chat; a message somebody else sends under such an id is', () => {
    const drawn = (by: LedgerSendRecord['by']) =>
      shape(placeLedgerRows([user('a', 'earlier', -60_000)], [note(by)], T0));
    expect(drawn({ kind: 'ferretry', feature: 'Agenda' })).toEqual([{ id: 'a', kind: 'user', send: undefined }]);
    expect(drawn({ kind: 'ferret', name: 'torrey' })).toHaveLength(2);
    expect(drawn(undefined)).toHaveLength(2);
  });
});

describe('a wait that ran out', () => {
  const message = 'The wait you declared has elapsed (the paint to dry). Re-check the condition and continue the task.';
  const by = { kind: 'ferretry', feature: 'Monitor' } as const;
  const told = (extra: Partial<LedgerSendRecord>) => send({ message, fate: 'delivered', fateAt: iso(1_000), ...extra });
  const drawn = (text: string, record: LedgerSendRecord) =>
    placeLedgerRows(conversationEntries([timedRow(1, 'user', text, iso(1_000))]), [record], T0 + 2_000);

  test('stands once: the line it has in the conversation is its send', () => {
    for (const record of [told({ by }), told({ senderKind: 'daemon' })])
      expect(shape(drawn(withItsLine(by, message), record))).toEqual([
        { id: sendRowId('send-1'), kind: 'system', send: 'send-1' },
      ]);
  });

  test('a person who sends the same words keeps a row of their own', () => {
    expect(shape(drawn(message, told({ by: { kind: 'owner' }, senderKind: 'human' })))).toHaveLength(2);
  });
});

describe('a notice of Ferretry’s that has landed', () => {
  const message = '[ferretry] The owner said no to “run gh pr comment”.';
  const notice = send({ sendId: 'tell:kernel:kernel.bypass:A5:no', message });
  const landed = (text: string) => conversationEntries([timedRow(1, 'user', text, iso(1_000))]);

  test('is one line in the chat, before the daemon confirmed it and after', () => {
    for (const record of [notice, { ...notice, fate: 'delivered' as const, fateAt: iso(1_500) }]) {
      const rows = placeLedgerRows(landed(message), [record], T0 + 2_000);
      expect(shape(rows)).toEqual([{ id: sendRowId(notice.sendId), kind: 'system', send: notice.sendId }]);
    }
  });

  test('is never taken for a message a person typed with the same words', () => {
    const typed = send({ message: 'The owner said no to “run gh pr comment”.' });
    expect(placeLedgerRows(landed(message), [typed], T0 + 2_000)).toHaveLength(2);
  });
});

describe('a send that has landed in the transcript before the daemon confirmed it', () => {
  test('is worn by the row it became, under the same key its bubble had, and is not drawn twice', () => {
    const before = placeLedgerRows([user('a', 'earlier', -60_000)], [send()], T0 + 1_000);
    expect(shape(before)).toEqual([
      { id: 'a', kind: 'user', send: undefined },
      { id: sendRowId('send-1'), kind: 'ledger', send: 'send-1' },
    ]);

    const landed = placeLedgerRows([user('a', 'earlier', -60_000), user('b', 'ship it', 1_000)], [send()], T0 + 2_000);
    expect(shape(landed)).toEqual([
      { id: 'a', kind: 'user', send: undefined },
      { id: sendRowId('send-1'), kind: 'user', send: 'send-1' },
    ]);
    // It wears the send's OWN fate: the browser never decides that it was delivered.
    expect(landed[1]?.send?.fate).toBe('accepted');

    const confirmed = placeLedgerRows(
      [user('a', 'earlier', -60_000), user('b', 'ship it', 1_000)],
      [send({ fate: 'delivered', fateAt: iso(1_500), evidence: { key: 'k', observedAt: iso(1_000) } })],
      T0 + 3_000,
    );
    expect(shape(confirmed)).toEqual(shape(landed));
    expect(confirmed[1]?.send?.fate).toBe('delivered');
  });

  test('that landed through a turn file the ledger has not named yet is one row at every moment, and no other row is kept back', () => {
    const pointer = turnFileInstruction('/s/turns/turn-008.md');
    const lands = (at: number) => user('t', pointer, at, { handoff: parseHandoffPointer(pointer) ?? undefined });
    const { path: _path, turn: _turn, ...own } = send();
    const ids = (row: TranscriptEntry, record: LedgerSendRecord, now: number) =>
      placeLedgerRows([row], [record], T0 + now).map(each => each.id);

    // Nobody can say yet whose the turn is: the message's own bubble alone. Named: that row, under the same key.
    expect(ids(lands(1_000), own, 1_100)).toEqual([sendRowId('send-1')]);
    expect(shape(placeLedgerRows([lands(1_000)], [{ ...own, path: 'turn-file', turn: 8 }], T0 + 1_200))).toEqual([
      { id: sendRowId('send-1'), kind: 'user', send: 'send-1' },
    ]);
    // It was another's after all, or the ledger is not heard of: the row is drawn, for good.
    expect(ids(lands(1_000), { ...own, path: 'turn-file', turn: 9 }, 1_200)).toEqual(['t', sendRowId('send-1')]);
    expect(ids(lands(1_000), own, 4_000)).toEqual(['t', sendRowId('send-1')]);
    // Nothing of the reader's is on its way that it could be: a row from before it, one typed as it is, a ferret's, one that is there; a clock that is off.
    expect(ids(lands(-60_000), own, -59_900)).toContain('t');
    expect(ids(lands(1_000), { ...own, path: 'direct' }, 1_100)).toContain('t');
    expect(ids(lands(1_000), { ...own, from: 'mv-2' }, 1_100)).toContain('t');
    expect(ids(lands(1_000), { ...own, fate: 'delivered', fateAt: iso(900) }, 1_100)).toContain('t');
    expect(ids(lands(1_000), own, -300_000)).toContain('t');
    // One that says it waits cannot have become it: stuck before the box, or in the queue for a reason. "Queued" with none may be a moment old.
    expect(ids(lands(1_000), { ...own, stuckAt: iso(500) }, 1_100)).toContain('t');
    const queue = { state: 'queued', stateAt: iso(0), revision: 1 } as const;
    expect(ids(lands(1_000), { ...own, queue: { ...queue, waitReason: 'busy' } }, 1_100)).toContain('t');
    expect(ids(lands(1_000), { ...own, queue }, 1_100)).toEqual([sendRowId('send-1')]);
    expect(ids(user('u', 'other words', 1_000), own, 1_100)).toContain('u');
  });

  test('is matched through whitespace a composer or a harness adds, and never across case', () => {
    expect(shape(placeLedgerRows([user('b', ' ship   it\n', 0)], [send()], T0))).toEqual([
      { id: sendRowId('send-1'), kind: 'user', send: 'send-1' },
    ]);
    expect(shape(placeLedgerRows([user('b', 'Ship it', 0)], [send()], T0))).toEqual([
      { id: 'b', kind: 'user', send: undefined },
      { id: sendRowId('send-1'), kind: 'ledger', send: 'send-1' },
    ]);
  });

  test('is never claimed by an identical OLDER message, nor by a row it cannot be timed against', () => {
    const older = placeLedgerRows([user('a', 'ship it', -60_000)], [send()], T0);
    expect(shape(older).map(row => row.kind)).toEqual(['user', 'ledger']);
    const untimed = placeLedgerRows([user('a', 'ship it')], [send()], T0);
    expect(shape(untimed).map(row => row.kind)).toEqual(['user', 'ledger']);
    const undated = placeLedgerRows([user('a', 'ship it', 0)], [send({ acceptedAt: 'not a date' })], T0);
    expect(shape(undated).map(row => row.kind)).toEqual(['user', 'ledger']);
    // Within the clock slack it is still the same message: the harness's clock can sit behind.
    const skewed = placeLedgerRows([user('a', 'ship it', -2_000)], [send()], T0);
    expect(shape(skewed)).toEqual([{ id: sendRowId('send-1'), kind: 'user', send: 'send-1' }]);
  });

  test('is matched by identity when it travelled as a turn file or a queued file', () => {
    const rows = placeLedgerRows(
      [
        user('t', 'Read the file …', undefined, { handoff: { kind: 'turn', name: 'turn-009', turn: 9, path: '/t' } }),
        user('q', 'Read the queued message file …', undefined, {
          handoff: { kind: 'queued', name: 'queued-send-q', sendId: 'send-q', path: '/q' },
        }),
      ],
      [
        send({ sendId: 'send-t', path: 'turn-file', turn: 9, message: 'a long\nmessage', acceptedAt: iso(1) }),
        send({ sendId: 'send-q', path: 'native-file', fate: 'queued', message: 'a queued\nmessage' }),
      ],
      T0,
    );
    expect(shape(rows)).toEqual([
      { id: sendRowId('send-t'), kind: 'user', send: 'send-t' },
      { id: sendRowId('send-q'), kind: 'user', send: 'send-q' },
    ]);
  });

  test('an answer on an item that went as a queued file is its row: the file has a name made of the id', () => {
    const typed = queuedMessageInstruction('/s/channel/queued-deliver__3a__an_1.md');
    const pointer = parseHandoffPointer(typed);
    if (pointer === null) throw new Error('no pointer');
    const rows = placeLedgerRows(
      [user('q', typed, undefined, { handoff: pointer })],
      [
        send({ sendId: 'deliver:an_2', path: 'native-file', fate: 'queued', message: 'another\nanswer' }),
        send({ sendId: 'deliver:an_1', path: 'native-file', fate: 'queued', message: 'a long\nanswer' }),
      ],
      T0,
    );
    expect(shape(rows)).toContainEqual({ id: sendRowId('deliver:an_1'), kind: 'user', send: 'deliver:an_1' });
    expect(shape(rows).filter(row => row.kind === 'user')).toHaveLength(1);
  });

  test('a turn file that carried several messages is one row; the members riding in it get no bubble of their own', () => {
    const queue = {
      state: 'delivered',
      stateAt: iso(2_000),
      revision: 1,
    } as const;
    const rows = placeLedgerRows(
      [user('t', 'Read the file …', undefined, { handoff: { kind: 'turn', name: 'turn-009', turn: 9, path: '/t' } })],
      [
        send({ sendId: 'send-lead', path: 'turn-file', turn: 9, message: 'combined', acceptedAt: iso(1), queue }),
        send({
          sendId: 'send-b',
          message: 'second',
          acceptedAt: iso(2),
          queue: { ...queue, deliveredAs: 'send-lead' },
        }),
        send({ sendId: 'send-c', message: 'third', acceptedAt: iso(3), queue: { ...queue, deliveredAs: 'send-lead' } }),
      ],
      T0 + 5_000,
    );
    expect(shape(rows)).toEqual([{ id: sendRowId('send-lead'), kind: 'user', send: 'send-lead' }]);
  });

  describe('an owner burst sent as ONE turn', () => {
    const queue = { state: 'delivered', stateAt: iso(2_000), revision: 1 } as const;
    const burst = [
      send({
        sendId: 'o1',
        message: 'one\n\ntwo\n\nthree',
        senderKind: 'human',
        fate: 'delivered',
        queue,
      }),
      send({
        sendId: 'o2',
        message: 'two',
        senderKind: 'human',
        acceptedAt: iso(2),
        queue: { ...queue, deliveredAs: 'o1' },
      }),
      send({
        sendId: 'o3',
        message: 'three',
        senderKind: 'human',
        acceptedAt: iso(3),
        queue: { ...queue, deliveredAs: 'o1' },
      }),
    ];

    test('keeps every owner bubble, each worn by its own send, once the transcript matches the one turn', () => {
      const rows = placeLedgerRows([user('t', 'one\n\ntwo\n\nthree', 1_000)], burst, T0 + 5_000);

      expect(shape(rows)).toEqual([
        { id: sendRowId('o1'), kind: 'user', send: 'o1' },
        { id: sendRowId('o2'), kind: 'user', send: 'o2' },
        { id: sendRowId('o3'), kind: 'user', send: 'o3' },
      ]);
      expect(rows.map(row => row.text)).toEqual(['one', 'two', 'three']);
    });

    test('a message nobody typed whose record keeps the line in front is one row without it, on its way and landed', () => {
      const by = { kind: 'owner', feature: 'Script', name: 'nova' } as const;
      const typed = (fate: LedgerSendRecord['fate']) =>
        send({ sendId: 's1', message: withItsLine(by, 'one'), senderKind: 'human', by, fate });
      const shown = (rows: readonly TranscriptEntry[]) => rows.map(row => [row.id, row.text]);

      expect(shown(placeLedgerRows([], [typed('queued')], T0 + 1_000))).toEqual([[sendRowId('s1'), 'one']]);
      for (const fate of ['queued', 'delivered'] as const)
        expect(shown(placeLedgerRows([user('t', 'one', 1_000)], [typed(fate)], T0 + 5_000))).toEqual([
          [sendRowId('s1'), 'one'],
        ]);
    });

    test('two messages of a script sent as one turn are a row each, without the line in front of each of them', () => {
      const by = { kind: 'owner', feature: 'Script', name: 'nova' } as const;
      const line = (words: string) => withItsLine(by, words);
      const sent = burst.slice(0, 2).map(each => ({ ...each, queue: { ...each.queue, by } }) as LedgerSendRecord);
      sent[0] = { ...(sent[0] as LedgerSendRecord), message: `${line('one')}\n\n${line('two')}` };
      // The chat has taken the first line off the row already.
      const rows = placeLedgerRows([user('t', `one\n\n${line('two')}`, 1_000)], sent, T0 + 5_000);

      expect(shape(rows).map(row => row.send)).toEqual(['o1', 'o2']);
      expect(rows.map(row => row.text)).toEqual(['one', 'two']);
    });

    test('a long answer and two messages sent as one queued file: the file is the first one’s, and each has its own row', () => {
      const lead = 'deliver:an_1';
      const answer = `answered\n${'fern '.repeat(120)}`;
      const joined = [
        { ...burst[0], sendId: lead, path: 'native-file', message: `${answer}\n\ntwo\n\nthree` } as LedgerSendRecord,
        ...burst.slice(1).map(each => ({ ...each, queue: { ...queue, deliveredAs: lead } })),
      ];
      const typed = queuedMessageInstruction('/s/channel/queued-deliver__3a__an_1.md');
      const handoff = parseHandoffPointer(typed) ?? undefined;
      const rows = placeLedgerRows([user('t', typed, 1_000, { handoff })], joined, T0 + 5_000);

      expect(shape(rows).map(row => row.send)).toEqual([lead, 'o2', 'o3']);
      expect(rows.map(row => row.text.trim())).toEqual([answer.trim(), 'two', 'three']);
    });

    test('keeps every owner bubble visible even when the turn cannot be split, however long ago it landed', () => {
      // The harness drew the turn with its own line breaks: the row is still the lead's, but it cannot be cut.
      const joined = [{ ...burst[0], message: 'one\ntwo\nthree' } as LedgerSendRecord, ...burst.slice(1)];
      const rows = placeLedgerRows([user('t', 'one\ntwo\nthree', 1_000)], joined, T0 + 3_600_000);

      expect(shape(rows)).toEqual([
        { id: sendRowId('o1'), kind: 'user', send: 'o1' },
        { id: sendRowId('o2'), kind: 'ledger', send: 'o2' },
        { id: sendRowId('o3'), kind: 'ledger', send: 'o3' },
      ]);
    });
  });

  describe('an owner message sent in ONE turn with ferret messages', () => {
    const queue = { state: 'delivered', stateAt: iso(2_000), revision: 1 } as const;
    const banner = (name: string, id: string) =>
      `[message · action from ferret ${name} (session ${id}) — not from the owner] To reply: fy send ${name} "<reply>"\n`;
    const fromA = `${banner('jovana', 'mxzls1ic-64a787eb')}helper-a is done`;
    const fromB = `${banner('jacobo', 'mxzls32b-65656005')}helper-b is done`;
    const own = send({
      sendId: 'own',
      message: 'status please',
      senderKind: 'human',
      fate: 'delivered',
      queue: { ...queue, deliveredAs: 'lead' },
    });
    /** The chat an hour later on a fresh page: nothing is remembered, only the transcript and the daemon's records. */
    const chat = (...parts: readonly string[]) => {
      const message = parts.join('\n\n');
      const lead = send({ sendId: 'lead', message, fromName: 'jovana', senderKind: 'human', fate: 'delivered', queue });
      const rows = [
        timedRow(1, 'user', message, iso(1_000)),
        timedRow(2, 'assistant-text', 'I look.', iso(1_500)),
        timedRow(3, 'assistant-text', 'All is green.', iso(2_000)),
        timedRow(4, 'user', 'Thanks', iso(9_000)),
      ];
      return placeLedgerRows(conversationEntries(rows), [own, lead], T0 + 3_600_000).map(row => [
        row.peer?.name ?? row.kind,
        row.text.split('\n')[0],
      ]);
    };

    test('stands above the answer it got, also when a ferret message came after it', () => {
      const drawn = chat(fromA, 'status please', fromB);
      expect(drawn.slice(0, 2)).toEqual([
        ['jovana', 'helper-a is done'],
        ['ledger', 'status please'],
      ]);
      expect(drawn.slice(-2)).toEqual([
        ['assistant', 'All is green.'],
        ['user', 'Thanks'],
      ]);
    });

    test('two of them, with a ferret message between, both stand under that entry, in the order they were sent', () => {
      const also = send({ ...own, sendId: 'own-2', message: 'and the logs', acceptedAt: iso(5) });
      const message = [fromA, 'status please', fromB, 'and the logs'].join('\n\n');
      const lead = send({ sendId: 'lead', message, fromName: 'jovana', senderKind: 'human', fate: 'delivered', queue });
      const rows = [timedRow(1, 'user', message, iso(1_000)), timedRow(2, 'assistant-text', 'Green.', iso(2_000))];
      const drawn = placeLedgerRows(conversationEntries(rows), [also, own, lead], T0 + 3_600_000);
      expect(drawn.map(row => row.ledger?.sendId ?? row.send?.sendId ?? row.text)).toEqual([
        'lead',
        'own',
        'own-2',
        'Green.',
      ]);
    });

    test('the same words said twice in one chat are two bubbles, each at its own entry', () => {
      const yes = { ...own, message: 'yes' };
      const message = [fromA, 'yes', fromB].join('\n\n');
      const lead = send({ sendId: 'lead', message, fromName: 'jovana', senderKind: 'human', fate: 'delivered', queue });
      const later = send({ sendId: 'later', message: 'yes', fate: 'delivered', acceptedAt: iso(8_000), queue });
      const rows = [
        timedRow(1, 'user', message, iso(1_000)),
        timedRow(2, 'assistant-text', 'Green.', iso(2_000)),
        timedRow(3, 'user', 'yes', iso(8_100)),
        timedRow(4, 'assistant-text', 'Done.', iso(9_000)),
      ];
      const drawn = placeLedgerRows(conversationEntries(rows), [later, yes, lead], T0 + 3_600_000);
      expect(drawn.map(row => row.ledger?.sendId ?? row.send?.sendId ?? row.text)).toEqual([
        'lead',
        'own',
        'Green.',
        'later',
        'Done.',
      ]);
    });

    test('sent first, it stays one bubble at its entry, above its answer', () => {
      const message = ['status please', fromB].join('\n\n');
      const first = send({ sendId: 'own', message, senderKind: 'human', fate: 'delivered', queue });
      const rows = [timedRow(1, 'user', message, iso(1_000)), timedRow(2, 'assistant-text', 'Green.', iso(2_000))];
      const drawn = placeLedgerRows(conversationEntries(rows), [first], T0 + 3_600_000);
      expect(drawn.map(row => row.send?.sendId ?? row.text)).toEqual(['own', 'Green.']);
    });

    test('while it still waits it stays at the end, and one given up on keeps its own note', () => {
      const message = [fromA, 'status please', fromB].join('\n\n');
      const lead = send({ sendId: 'lead', message, fromName: 'jovana', senderKind: 'human', fate: 'delivered', queue });
      const rows = [timedRow(1, 'user', message, iso(1_000)), timedRow(2, 'assistant-text', 'Green.', iso(2_000))];
      const waiting = send({
        sendId: 'w',
        message: 'later on',
        senderKind: 'human',
        acceptedAt: iso(3_000),
        fate: 'queued',
      });
      const last = placeLedgerRows(conversationEntries(rows), [waiting, own, lead], T0 + 4_000).at(-1);
      expect(last?.ledger?.sendId).toBe('w');
      const failed = { ...own, fate: 'cancelled' as const, fateAt: iso(500) };
      const drawn = placeLedgerRows(conversationEntries(rows), [failed, lead], T0 + 4_000);
      expect(drawn.filter(row => row.ledger?.sendId === 'own').map(row => row.settled !== undefined)).toEqual([true]);
    });

    describe('every message of the entry has a card of its own, by the record the daemon keeps of it', () => {
      const helperB = send({
        sendId: 'b',
        message: 'helper-b is done',
        senderKind: 'agent',
        from: 'mxzls32b-65656005',
        fromName: 'jacobo',
        fate: 'delivered',
        acceptedAt: iso(9),
        queue: { ...queue, deliveredAs: 'lead' },
      });
      /** Who each row is from and what it says, then the answer. */
      const cards = (
        records: readonly LedgerSendRecord[],
        parts: readonly string[],
        extra: Partial<LedgerSendRecord> = {},
        typed = parts.join('\n\n'),
      ) => {
        const lead = send({ sendId: 'lead', message: parts.join('\n\n'), fate: 'delivered', queue, ...extra });
        const rows = [timedRow(1, 'user', typed, iso(1_000)), timedRow(2, 'assistant-text', 'Green.', iso(2_000))];
        return placeLedgerRows(conversationEntries(rows), [...records, lead], T0 + 3_600_000);
      };
      const read = (rows: readonly TranscriptEntry[]) => rows.map(row => [row.peer?.name ?? row.kind, row.text]);

      test('ferret, owner, ferret', () => {
        const drawn = cards([own, helperB], [fromA, 'status please', fromB], { fromName: 'jovana' });
        expect(read(drawn)).toEqual([
          ['jovana', 'helper-a is done'],
          ['user', 'status please'],
          ['jacobo', 'helper-b is done'],
          ['assistant', 'Green.'],
        ]);
        expect(drawn.map(row => row.send?.sendId)).toEqual(['lead', 'own', 'b', undefined]);
        expect(drawn[2]?.peer).toMatchObject({ sessionId: 'mxzls32b-65656005', label: 'action' });
      });

      test('the owner first: the ferret message after it is not in the owner bubble', () => {
        const drawn = cards([helperB], ['status please', fromB], { senderKind: 'human', fromName: 'jacobo' });
        expect(read(drawn).slice(0, 2)).toEqual([
          ['user', 'status please'],
          ['jacobo', 'helper-b is done'],
        ]);
        // The bubble's own record says only the owner's words, and names nobody else.
        expect(drawn[0]?.send).toMatchObject({ sendId: 'lead', message: 'status please' });
        expect(isOwnSend(drawn[0]?.send as LedgerSendRecord)).toBe(true);
      });

      test('the same when the entry went through a file', () => {
        const parts = [fromA, 'status please', fromB];
        const typed = queuedMessageInstruction('/t/channel/queued-lead.md');
        const extra = { fromName: 'jovana', path: 'native-file' } as const;
        const rows = cards([own, helperB], parts, extra, typed);
        expect(read(rows).slice(0, 3)).toEqual([
          ['jovana', 'helper-a is done'],
          ['user', 'status please'],
          ['jacobo', 'helper-b is done'],
        ]);
        expect(rows.some(row => row.handoff !== undefined)).toBe(false);
      });

      test('a turn of ferrets only stays as its own numbers say, also when one quotes another whole', () => {
        const place = (text: string, at: number) => text.replace('[message', () => `[${at}/2 · message`);
        const parts = [
          '[2 messages from ferrets, oldest first — not from the owner]',
          place(`${fromA}\n\n${fromB}`, 1),
          place(fromB, 2),
        ];
        expect(read(cards([helperB], parts, { fromName: 'jovana' }))).toEqual([
          ['jovana', `helper-a is done\n\n${fromB}`],
          ['jacobo', 'helper-b is done'],
          ['assistant', 'Green.'],
        ]);
      });

      test('a turn of ferrets only whose numbers cannot be read stays whole, never the words of the owner', () => {
        const place = (text: string, at: number) => text.replace('[message', () => `[${at}/2 · message`);
        // The second ferret quotes a numbered header, so the turn no longer reads as two messages.
        const quoting = { ...helperB, message: `jovana wrote:\n\n${place(fromA, 1)}` };
        const parts = [
          '[2 messages from ferrets, oldest first — not from the owner]',
          place(fromA, 1),
          `${place(banner('jacobo', 'mxzls32b-65656005'), 2)}${quoting.message}`,
        ];
        const extra = { senderKind: 'agent', from: 'mxzls1ic-64a787eb', fromName: 'jovana' } as const;
        const file = queuedMessageInstruction('/t/channel/queued-lead.md');
        for (const typed of [parts.join('\n\n'), file]) {
          const drawn = cards([quoting], parts, extra, typed);
          expect(drawn.map(row => row.send?.sendId)).toEqual(['lead', undefined]);
          expect(isOwnSend(drawn[0]?.send as LedgerSendRecord)).toBe(false);
        }
      });

      test('words are never put under a name the record does not carry', () => {
        const parts = [fromA, 'status please', fromB];
        const whole = [
          ['jovana', `helper-a is done\n\nstatus please\n\n${fromB}`],
          ['ledger', 'status please'],
          ['assistant', 'Green.'],
        ];
        // Another session than the header names, other words than the entry holds, or a header that is not one.
        for (const rider of [
          { ...helperB, from: 'mxzother-00000000' },
          { ...helperB, message: 'helper-b is NOT done' },
          { ...helperB, message: 'is done' },
        ])
          expect(read(cards([own, rider], parts, { fromName: 'jovana' }))).toEqual(whole);
        // A header quoted by a ferret is that ferret's own words.
        const quoting = { ...helperB, message: `jovana wrote:\n\n${fromA}` };
        const quoted = [fromA, 'status please', `${banner('jacobo', 'mxzls32b-65656005')}${quoting.message}`];
        expect(read(cards([own, quoting], quoted, { fromName: 'jovana' }))).toEqual([
          ['jovana', 'helper-a is done'],
          ['user', 'status please'],
          ['jacobo', quoting.message],
          ['assistant', 'Green.'],
        ]);
      });
    });

    test('is never drawn as the words of the ferret it was sent with', () => {
      const drawn = chat(fromA, 'status please');
      expect(drawn.slice(0, 2)).toEqual([
        ['jovana', 'helper-a is done'],
        ['user', 'status please'],
      ]);
    });
  });

  test('a member of a combined turn whose lead is not on screen still gets its own bubble', () => {
    const rows = placeLedgerRows(
      [],
      [
        send({
          sendId: 'send-b',
          message: 'second',
          queue: { state: 'delivered', stateAt: iso(2_000), revision: 1, deliveredAs: 'send-lead' },
        }),
      ],
      T0 + 5_000,
    );
    expect(shape(rows)).toEqual([{ id: sendRowId('send-b'), kind: 'ledger', send: 'send-b' }]);
  });

  test('settled sends are never worn: a failure stays its own note, at the time it was sent, beside any look-alike', () => {
    const rows = placeLedgerRows([user('b', 'ship it', 1_000)], [send({ fate: 'timed_out' })], T0 + 2_000);
    expect(shape(rows).map(row => row.kind)).toEqual(['ledger', 'user']);
  });
});

describe('several sends of the same words', () => {
  test('each lands on the row nearest where its own message was written, one to one', () => {
    const rows = placeLedgerRows(
      [user('r1', 'yes', 1_000), user('r2', 'yes', 4_000)],
      [
        send({ sendId: 'first', message: 'yes', fate: 'delivered', evidence: { key: 'k1', observedAt: iso(1_000) } }),
        send({ sendId: 'second', message: 'yes', acceptedAt: iso(3_000) }),
      ],
      T0 + 5_000,
    );
    expect(shape(rows)).toEqual([
      { id: sendRowId('first'), kind: 'user', send: 'first' },
      { id: sendRowId('second'), kind: 'user', send: 'second' },
    ]);
  });

  test('the earlier send takes the one row that has landed, and the later keeps its bubble', () => {
    const rows = placeLedgerRows(
      [user('r1', 'yes', 1_000)],
      [send({ sendId: 'first', message: 'yes' }), send({ sendId: 'second', message: 'yes', acceptedAt: iso(3_000) })],
      T0 + 4_000,
    );
    expect(shape(rows)).toEqual([
      { id: sendRowId('first'), kind: 'user', send: 'first' },
      { id: sendRowId('second'), kind: 'ledger', send: 'second' },
    ]);
  });

  test('a delivered send whose row is off the page cannot take the row a newer send just landed on', () => {
    const rows = placeLedgerRows(
      [user('r2', 'continue', 100_000)],
      [
        send({ sendId: 'old', message: 'continue', fate: 'delivered', evidence: { key: 'k', observedAt: iso(1_000) } }),
        send({ sendId: 'new', message: 'continue', acceptedAt: iso(99_500) }),
      ],
      T0 + 101_000,
    );
    expect(shape(rows)).toEqual([{ id: sendRowId('new'), kind: 'user', send: 'new' }]);
  });
});

describe('sends the harness joined into one message', () => {
  const a = send({ sendId: 'a', message: 'Check the deploy logs' });
  const b = send({ sendId: 'b', message: 'and the error budget', acceptedAt: iso(150) });

  test('are worn by that one row, under the last send’s key, and neither keeps a bubble', () => {
    const rows = placeLedgerRows([user('m', 'Check the deploy logsand the error budget', 1_000)], [a, b], T0 + 2_000);
    expect(shape(rows)).toEqual([{ id: sendRowId('b'), kind: 'user', send: 'b' }]);
  });

  test('only when the row is EXACTLY consecutive sends, each sent before the row was written', () => {
    const reversed = placeLedgerRows([user('m', 'and the error budgetCheck the deploy logs', 1_000)], [a, b], T0);
    expect(shape(reversed).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
    const longer = placeLedgerRows([user('m', 'Check the deploy logsand the error budget!', 1_000)], [a, b], T0);
    expect(shape(longer).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
    const one = placeLedgerRows([user('m', 'Check the deploy logs', 1_000)], [a], T0);
    expect(shape(one)).toEqual([{ id: sendRowId('a'), kind: 'user', send: 'a' }]);
    const early = placeLedgerRows(
      [user('m', 'Check the deploy logsand the error budget', 1_000)],
      [a, send({ ...b, acceptedAt: iso(60_000) })],
      T0,
    );
    expect(shape(early).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
    const undated = placeLedgerRows(
      [user('m', 'Check the deploy logsand the error budget', 1_000)],
      [a, send({ ...b, acceptedAt: 'not a date' })],
      T0,
    );
    expect(shape(undated).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
  });

  test('never from an untimed row, a hand-off row, or a row another send already wears', () => {
    const untimed = placeLedgerRows([user('m', 'Check the deploy logsand the error budget')], [a, b], T0);
    expect(shape(untimed).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
    const handoff = placeLedgerRows(
      [
        user('m', 'Check the deploy logsand the error budget', 1_000, {
          handoff: { kind: 'turn', name: 'turn-001', turn: 1, path: '/t' },
        }),
      ],
      [a, b],
      T0,
    );
    expect(shape(handoff).map(row => row.kind)).toEqual(['user', 'ledger', 'ledger']);
    const worn = placeLedgerRows(
      [user('m', 'Check the deploy logs', 1_000), user('n', 'and the error budget', 1_000)],
      [a, b],
      T0,
    );
    expect(shape(worn)).toEqual([
      { id: sendRowId('a'), kind: 'user', send: 'a' },
      { id: sendRowId('b'), kind: 'user', send: 'b' },
    ]);
  });
});

describe('a delivered send the loaded transcript does not show yet', () => {
  const delivered = (overrides: Partial<LedgerSendRecord> = {}) =>
    send({ fate: 'delivered', fateAt: iso(1_500), ...overrides });

  test('keeps its bubble for a moment, so a confirmation that outruns the transcript read does not blink it out', () => {
    expect(shape(placeLedgerRows([user('a', 'earlier', -60_000)], [delivered()], T0 + 2_000))).toEqual([
      { id: 'a', kind: 'user', send: undefined },
      { id: sendRowId('send-1'), kind: 'ledger', send: 'send-1' },
    ]);
    // The daemon's own observation dates it when no fate time came with it.
    const observed = delivered({ fateAt: undefined, evidence: { key: 'k', observedAt: iso(1_000) } });
    expect(shape(placeLedgerRows([], [observed], T0 + 2_000)).map(row => row.kind)).toEqual(['ledger']);
  });

  test('lets go once the moment has passed, or when it was never dated', () => {
    expect(placeLedgerRows([], [delivered()], T0 + 1_500 + LANDING_GRACE_MS + 1)).toEqual([]);
    expect(placeLedgerRows([], [delivered({ fateAt: undefined })], T0 + 2_000)).toEqual([]);
  });

  test('defers to any unexplained message written after it, which is most likely this one in another shape', () => {
    expect(shape(placeLedgerRows([user('x', 'ship it (redacted)', 1_000)], [delivered()], T0 + 2_000))).toEqual([
      { id: 'x', kind: 'user', send: undefined },
    ]);
    expect(shape(placeLedgerRows([user('x', 'something')], [delivered()], T0 + 2_000))).toEqual([
      { id: 'x', kind: 'user', send: undefined },
    ]);
    // An undated send is compared against every row.
    expect(
      shape(placeLedgerRows([user('x', 'something', -60_000)], [delivered({ acceptedAt: 'nope' })], T0 + 2_000)),
    ).toEqual([{ id: 'x', kind: 'user', send: undefined }]);
  });
});

describe('a send followed by a note the agent drained from its queue mid-turn', () => {
  // The owner's report: the message drawn twice — once bare, once with its ticks after the Instructions
  // row. The agent had it exactly once; the note it was sent while busy is written after the tool call it
  // waited behind but stamped with the time it was queued, and that step back used to date the owner's
  // row a day early, so the row could not be the send.
  const sentAt = '2026-11-01T00:33:01.019Z';
  const words =
    "what's going on here? also im going out for halloween tonight. block it on the cal thanks. 6pm to 11pm";
  const note = turnFileInstruction('/home/kirin/.ferretry/state/sessions/s1/turns/turn-169.md');
  const log = [
    timedRow(1, 'assistant-text', 'The claim card is now closed.', '2026-11-01T00:23:36.000Z'),
    timedRow(2, 'user', words, '2026-11-01T00:33:01.000Z'),
    timedRow(3, 'tool-call', '{"command":"date"}', '2026-11-01T00:33:06.000Z', { tool: { name: 'Bash', id: 'clock' } }),
    timedRow(4, 'tool-result', 'Invented clock output', '2026-11-01T00:33:06.000Z', {
      tool: { name: '', id: 'clock' },
    }),
    timedRow(5, 'user', note, '2026-11-01T00:33:01.000Z'),
  ];
  const owner = send({
    sendId: 'a5a86528',
    acceptedAt: sentAt,
    message: words,
    turn: 168,
    fate: 'delivered',
    fateAt: '2026-11-01T00:33:01.631Z',
    evidence: { key: '323ec0d1', observedAt: '2026-11-01T00:33:01.181Z' },
  });
  const instructions = send({
    sendId: 'instructions-1cf9802d9430b9',
    acceptedAt: '2026-11-01T00:33:01.513Z',
    message: 'Ferretry changed part of the instructions you were started with.',
    path: 'turn-file',
    turn: 169,
    fate: 'delivered',
    fateAt: '2026-11-01T00:33:07.120Z',
    evidence: { key: 'ad297191', observedAt: '2026-11-01T00:33:06.779Z' },
  });

  test('draws the message once, on its own row, and the note on its hand-off row', () => {
    for (const nowMs of [Date.parse('2026-11-01T00:33:13.000Z'), Date.parse('2026-11-01T00:40:00.000Z')]) {
      const rows = placeLedgerRows(conversationEntries(log), [owner, instructions], nowMs);
      const users = rows.filter(row => row.kind === 'user' || row.kind === 'ledger');
      expect(users.map(row => ({ kind: row.kind, send: row.send?.sendId ?? row.ledger?.sendId }))).toEqual([
        { kind: 'user', send: 'a5a86528' },
        { kind: 'user', send: 'instructions-1cf9802d9430b9' },
      ]);
      expect(rows.filter(row => row.text === words)).toHaveLength(1);
    }
  });
});

describe('isOwnSend', () => {
  test('is the reader’s own send, and not a teammate’s message or Ferretry’s notice', () => {
    expect(isOwnSend(send())).toBe(true);
    expect(isOwnSend(send({ from: 'mv-1' }))).toBe(false);
    expect(isOwnSend(send({ fromName: 'torrey' }))).toBe(false);
    expect(isOwnSend(send({ senderKind: 'daemon' }))).toBe(false);
    expect(isOwnSend(send({ message: '[message from ferret nero]\nFYI\n\nthe rail landed' }))).toBe(false);
    expect(isOwnSend(send({ by: { kind: 'ferretry', feature: 'Instructions' } }))).toBe(false);
  });
});

describe('handedOverDraft', () => {
  test('reads a file-borne send’s message and its files, and nothing for a typed one', () => {
    const message = 'Look at this\n\nAttached files — open them from these paths:\n- /s/att/screen.png (image/png)';
    expect(handedOverDraft(send({ path: 'turn-file', message }))).toEqual({
      message: 'Look at this',
      files: [{ path: '/s/att/screen.png', mime: 'image/png' }],
    });
    expect(handedOverDraft(send({ path: 'native-file', message: 'long' }))).toEqual({ message: 'long', files: [] });
    expect(handedOverDraft(send({ path: 'direct' }))).toBeUndefined();
    expect(handedOverDraft(send({ path: undefined }))).toBeUndefined();
  });
});

/**
 * &B157, the incident's own records: Claude Code 2.1.317 writes an UNTIMED copy of each message before
 * the real, timed record. The daemon sent "moved" once, by the direct path, and proved it delivered on
 * the timed record — but the chat drew a bare bubble (no time, no ticks) above the ticked one.
 */
describe('a direct send the harness wrote twice, once with no time', () => {
  const nowMs = Date.parse('2026-11-04T04:41:00.000Z');
  const moved = (sendId: string, acceptedAt: string, key: string, observedAt: string): LedgerSendRecord =>
    send({
      sendId,
      acceptedAt,
      message: 'moved',
      path: 'direct',
      fate: 'delivered',
      fateAt: observedAt,
      evidence: { key, observedAt },
    });
  const own = (rows: readonly TranscriptEntry[]) =>
    rows
      .filter(row => row.kind === 'user' || row.kind === 'ledger')
      .map(row => ({ kind: row.kind, text: row.text, send: row.send?.sendId ?? row.ledger?.sendId }));

  test('is one bubble, the timed row wearing the send', () => {
    const log = [
      timedRow(1, 'assistant-text', 'Move the invented card to Implement.', '2026-11-04T04:39:00.000Z'),
      timedRow(2, 'turn', 'completed', '2026-11-04T04:39:00.000Z'),
      timedRow(3, 'user', 'moved', '2026-11-04T04:39:30.000Z'),
      timedRow(4, 'tool-call', '{"command":"fy task show F923"}', '2026-11-04T04:39:33.000Z', {
        tool: { name: 'Bash', id: 'card' },
      }),
    ];
    const delivered = moved('87d1d58d', '2026-11-04T04:39:30.495Z', '66d6883c', '2026-11-04T04:39:30.653Z');
    const rows = placeLedgerRows(conversationEntries(log), [delivered], nowMs);
    expect(own(rows)).toEqual([{ kind: 'user', text: 'moved', send: '87d1d58d' }]);
    const bubble = rows.find(row => row.kind === 'user');
    expect(bubble?.id).toBe(sendRowId('87d1d58d'));
    expect(bubble?.at).toBe(Date.parse('2026-11-04T04:39:30.000Z'));
  });

  test('keeps a real second send of the same words as a second bubble', () => {
    const log = [
      timedRow(1, 'user', 'moved', '2026-11-04T04:39:30.000Z'),
      timedRow(2, 'assistant-text', 'Checking.', '2026-11-04T04:39:31.000Z'),
      timedRow(3, 'user', 'moved', '2026-11-04T04:39:50.000Z'),
    ];
    const first = moved('send-a', '2026-11-04T04:39:30.495Z', 'key-a', '2026-11-04T04:39:30.653Z');
    const second = moved('send-b', '2026-11-04T04:39:50.100Z', 'key-b', '2026-11-04T04:39:50.300Z');
    const rows = placeLedgerRows(conversationEntries(log), [first, second], nowMs);
    expect(own(rows)).toEqual([
      { kind: 'user', text: 'moved', send: 'send-a' },
      { kind: 'user', text: 'moved', send: 'send-b' },
    ]);
  });

  test('keeps a second send typed straight after the first, with nothing between the two', () => {
    const log = [
      timedRow(1, 'user', 'moved', '2026-11-04T04:39:30.000Z'),
      timedRow(2, 'user', 'moved', '2026-11-04T04:39:31.000Z'),
    ];
    const first = moved('send-a', '2026-11-04T04:39:30.100Z', 'key-a', '2026-11-04T04:39:30.300Z');
    const second = moved('send-b', '2026-11-04T04:39:30.900Z', 'key-b', '2026-11-04T04:39:31.200Z');
    const rows = placeLedgerRows(conversationEntries(log), [first, second], nowMs);
    expect(own(rows).map(row => row.send)).toEqual(['send-a', 'send-b']);
  });
});
