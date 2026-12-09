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
