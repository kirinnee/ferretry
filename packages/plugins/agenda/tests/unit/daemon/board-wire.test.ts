import { describe, expect, test } from 'bun:test';
import { AskItemSchema, AskListSnapshotSchema, type AskKind } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MachineAgendaView } from '../../../daemon/lib/machine-agenda.ts';
import { wireItem } from '../../../daemon/lib/board-wire.ts';
import { AgendaRollup } from '../../../daemon/lib/rollup.ts';
import { readRows } from '../../../daemon/lib/find-pages.ts';
import { raiseAsk } from './support.ts';

const KINDS: readonly AskKind[] = ['task', 'yesno', 'permission', 'review', 'notice', 'reply'];

describe('the roll-up and the machine agenda keep their v1 wire shape, built from v2', () => {
  test('every ask kind reads as a valid v1 item', async () => {
    const store = new StubAsksV2Store();
    for (const kind of KINDS) await raiseAsk(store, 'f1', kind, { kind });
    const { rows } = await readRows(store.view('agenda'), { in: 'ferret:f1', state: ['open'] });
    expect(rows).toHaveLength(KINDS.length);
    for (const row of rows) expect(AskItemSchema.safeParse(wireItem(row)).error).toBeUndefined();
  });

  test('the roll-up groups open asks by ferret in ferret-id order and pages without splitting a ferret', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f2', 'a');
    await raiseAsk(store, 'f1', 'b');
    await raiseAsk(store, 'f1', 'c');
    const rollup = new AgendaRollup(store.view('agenda'));
    const first = await rollup.page({ limit: 1 });
    expect(first.sessions.map(session => [session.sessionId, session.items.length])).toEqual([['f1', 2]]);
    expect(first.next).toBe('f1');
    const second = await rollup.page({ limit: 1, after: first.next });
    expect(second.sessions.map(session => session.sessionId)).toEqual(['f2']);
    expect(second.next).toBeUndefined();
  });

  test('a topic is no item of the roll-up: a ferret that only keeps one is not in it', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'a');
    await raiseAsk(store, 'f2', 'b');
    const asks = store.view('agenda');
    const rollup = new AgendaRollup({
      find: async query => {
        const page = await asks.find(query);
        return { ...page, rows: page.rows.map(row => (row.from === 'f2' ? { ...row, type: 'topic' as const } : row)) };
      },
    });
    expect((await rollup.page({})).sessions.map(session => session.sessionId)).toEqual(['f1']);
  });

  test('the machine agenda lists asks about the machine and validates as a list snapshot', async () => {
    const store = new StubAsksV2Store();
    const host = store.view('agenda');
    await store.view('doctor').raise(
      {
        kind: 'notice',
        title: 'Disk is full',
        why: 'cleanup needed',
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: 'raise:disk' as never },
    );
    await raiseAsk(store, 'f1', 'not-machine');
    const board = await new MachineAgendaView(host, () => '2026-12-09T00:00:00.000Z').list();
    expect(board.items.map(item => item.subject)).toEqual(['Disk is full']);
    expect(AskListSnapshotSchema.safeParse(board).error).toBeUndefined();
  });
});

describe('the machine agenda lists only the old kinds of ask', () => {
  test('a topic and an agenda are never asked for: its verbs would skip the round’s checks', async () => {
    const asked: { type?: readonly string[]; state?: readonly string[] }[] = [];
    const view = new MachineAgendaView(
      {
        find: async (query: unknown) => {
          asked.push(query as never);
          return { rows: [], next: null } as never;
        },
        show: async () => undefined,
        ownerAction: async () => undefined,
      } as never,
      () => '2026-12-17T00:00:00.000Z',
    );
    await view.list();
    expect(asked).toHaveLength(2);
    for (const query of asked) {
      expect(query.type).toContain('task');
      expect(query.type).not.toContain('topic');
      expect(query.type).not.toContain('agenda');
    }
  });
});

describe('wireItem reads the parts of a row a kind needs', () => {
  const row = (over: Record<string, unknown>) =>
    ({
      id: 'A1',
      ref: '^A1',
      type: 'choice',
      state: 'open',
      title: 'Pick one',
      urgency: 1,
      waiting: 'owner',
      about: { kind: 'ferret', ref: 'f1' },
      from: 'f1',
      raisedBy: 'agent',
      at: '2026-12-09T09:00:00.000Z',
      ...over,
    }) as never;

  test('a choice with two or more options is a multiple choice with their words; fewer is a plain task', () => {
    const full = { options: [{ label: 'A', description: 'first' }, { label: 'B' }] } as never;
    expect(wireItem(row({}), full)).toMatchObject({
      ask: { kind: 'multiple-choice', options: [{ label: 'A', description: 'first' }, { label: 'B' }] },
    });
    expect(wireItem(row({}), { options: [{ label: 'A' }] } as never)).toMatchObject({ ask: { kind: 'task' } });
    expect(wireItem(row({}))).toMatchObject({ ask: { kind: 'task' } });
  });

  test('an ask resting on its ferret says so, and a snoozed one says until when', () => {
    expect(wireItem(row({ type: 'task', waiting: 'ferret' }))).toMatchObject({ waitingOn: 'ferret' });
    expect(wireItem(row({ type: 'task', waiting: 'snoozed', snoozedUntil: '2026-12-10T00:00:00.000Z' }))).toMatchObject(
      { parked: { reason: 'snoozed' } },
    );
  });
});

describe('readRows', () => {
  test('stops at its page bound and says it was cut', async () => {
    const store = new StubAsksV2Store();
    for (let n = 0; n < 5; n += 1) await raiseAsk(store, 'f1', `k${String(n)}`);
    const cut = await readRows(store.view('agenda'), { in: 'ferret:f1', state: ['open'], limit: 2 }, 2);
    expect(cut.rows).toHaveLength(4);
    expect(cut.truncated).toBe(true);
    const whole = await readRows(store.view('agenda'), { in: 'ferret:f1', state: ['open'], limit: 2 }, 5);
    expect(whole).toMatchObject({ truncated: false });
    expect(whole.rows).toHaveLength(5);
  });
});

describe('R1 M4: the machine agenda reads an archived ask by how it closed', () => {
  const archived = (over: Record<string, unknown>) =>
    ({
      id: 'A7',
      ref: '^A7',
      type: 'yesno',
      state: 'archived',
      title: 'Ship it?',
      why: 'ready',
      urgency: 1,
      waiting: 'owner',
      about: { kind: 'machine' },
      raisedBy: 'daemon',
      at: '2026-12-01T09:00:00.000Z',
      closedAt: '2026-12-01T10:00:00.000Z',
      version: 3,
      ...over,
    }) as never;
  const viewOf = (full: unknown) =>
    new MachineAgendaView(
      { show: async () => full, find: async () => ({ rows: [] }), ownerAction: async () => undefined } as never,
      () => '2026-12-11T00:00:00.000Z',
    );

  test('an archived ask that carries an answer is done', async () => {
    const found = await viewOf(archived({ answer: { effect: 'choose', choice: 'Yes' }, answeredBy: 'host' })).find(
      'A7',
    );
    expect(found).toMatchObject({ disposition: 'done' });
  });

  test('an archived ask closed without an answer is dismissed', async () => {
    const found = await viewOf(archived({ closeReason: 'dismissed' })).find('A7');
    expect(found).toMatchObject({ disposition: 'dismissed' });
  });
});
