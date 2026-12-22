import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import {
  KeyedSerialExecutor,
  type SendLedger,
  type LedgerRecord as SendRecord,
  type SessionId,
} from '../../../contract/index.ts';
import { SendOwnership, olderMailboxSend } from '../../../daemon/lib/attempts/ownership.ts';
import { MemoryStore } from './support.ts';

const ferret = 'invented-ferret' as SessionId;
const row = (sendId: string, owner?: SendRecord['owner']): SendRecord => ({
  sendId,
  owner,
  acceptedAt: '2026-12-20T00:00:00.000Z',
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  fate: 'accepted',
});

function world(count = 0) {
  const rows: SendRecord[] = Array.from({ length: count }, (_, i) => row(`invented-${i}`, 'tail'));
  const attempts = new MemoryStore();
  for (const current of rows)
    attempts.entries.set(current.sendId, {
      sendId: current.sendId,
      text: current.message,
      order: ['typed'],
      attempts: [{ n: 1, channel: 'typed', phase: 'prepared', at: instantFromEpochMs(1000) }],
    });
  const trace: string[] = [];
  let local = true;
  let afterWrite = (): void => undefined;
  let dispatch = async (current: SendRecord) => {
    trace.push(`send ${current.sendId}`);
    const at = rows.findIndex(row => row.sendId === current.sendId);
    rows[at] = { ...rows[at]!, fate: 'delivered', untyped: false };
  };
  const ledger = {
    list: async () => [...rows],
    accept: async (_id: string, current: SendRecord) => {
      const prior = rows.find(row => row.sendId === current.sendId);
      if (prior !== undefined && prior.fate !== 'withdrawn') return { record: prior, created: false };
      if (prior === undefined) rows.push(current);
      else rows[rows.indexOf(prior)] = current;
      return { record: current, created: true };
    },
    settle: async (_id: string, sendId: string, patch: Partial<SendRecord>) => {
      const at = rows.findIndex(row => row.sendId === sendId);
      if (at < 0) return undefined;
      rows[at] = { ...rows[at]!, ...patch };
      trace.push(`move ${sendId}`);
      afterWrite();
      return rows[at];
    },
  } as unknown as SendLedger;
  const serial = new KeyedSerialExecutor();
  const make = (localRead: () => boolean | Promise<boolean> = () => local) =>
    new SendOwnership({
      ferret,
      ledger,
      attempts,
      serial,
      local: localRead,
      dispatchMailbox: async row => await dispatch(row),
      wakeMailbox: current => trace.push(`wake ${current.sendId}`),
      yieldToLoop: async () => {
        trace.push('yield');
      },
    });
  return {
    rows,
    attempts,
    serial,
    trace,
    make,
    remote: () => {
      local = false;
    },
    afterWrite: (fn: () => void) => {
      afterWrite = fn;
    },
    dispatch: (fn: typeof dispatch) => {
      dispatch = fn;
    },
  };
}

test('queued and held Mailbox rows fence new Tail ownership, while closed rows and Tail rows do not', async () => {
  const w = world();
  w.rows.push({ ...row('old'), fate: 'queued', held: true });
  expect(olderMailboxSend(w.rows)).toBe(true);
  expect((await w.make().accept(row('new'), true)).record.owner).toBe('mailbox');
  w.rows.splice(0, w.rows.length, { ...row('closed'), fate: 'unaccounted' });
  expect((await w.make().accept(row('tail'), true)).record.owner).toBe('tail');
  expect((await w.make().accept(row('switched-off'), false)).record.owner).toBe('mailbox');
  expect(olderMailboxSend(w.rows, 'missing')).toBe(false);
});

test('a withdrawn row that ever belonged to Mailbox never becomes Tail on reacceptance', async () => {
  const w = world();
  w.rows.push({ ...row('old'), fate: 'withdrawn' });
  expect((await w.make().accept(row('old'), true)).record.owner).toBe('mailbox');
});

test('R at handover moves a prepared Tail row behind an older Mailbox row; stale owner rows never hand over', async () => {
  const w = world(1);
  w.rows.unshift(row('older', 'mailbox'));
  expect(await w.serial.runExclusive(() => w.make().beforeHand('invented-0'))).toBe(false);
  expect(w.rows[1]?.owner).toBe('mailbox');
  expect(w.trace).toEqual(['move invented-0', 'wake invented-0']);
  const entry = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(entry.sendId, { ...entry, attempts: [{ ...entry.attempts[0]!, phase: 'handed' }] });
  expect(await w.serial.runExclusive(() => w.make().beforeHand('invented-0'))).toBe(false);
  expect(await w.serial.runExclusive(() => w.make().beforeHand('missing'))).toBe(false);
});

test('each oldest row is sent before the next row moves, with a loop turn between them', async () => {
  const w = world(2);
  expect(await w.make().movePrepared(true)).toBe(2);
  expect(w.trace).toEqual([
    'move invented-0',
    'send invented-0',
    'yield',
    'move invented-1',
    'send invented-1',
    'yield',
  ]);
});

for (const count of [1, 2, 5])
  for (let crash = 1; crash <= count; crash += 1)
    test(`a crash after write ${crash}/${count} recovers Mailbox ownership in the original order`, async () => {
      const w = world(count);
      let written = 0;
      w.afterWrite(() => {
        written += 1;
        if (written === crash) throw new Error('invented crash');
      });
      await expect(w.make().movePrepared(true)).rejects.toThrow('invented crash');
      w.afterWrite(() => undefined);
      // The existing Mailbox tracker recovers its own durable untyped rows before the Tail resumes.
      for (let at = 0; at < w.rows.length; at += 1) {
        const current = w.rows[at]!;
        if (current.owner === 'mailbox' && current.untyped === true) {
          w.trace.push(`send ${current.sendId}`);
          w.rows[at] = { ...current, fate: 'delivered', untyped: false };
        }
      }
      await w.make().movePrepared(true);
      expect(w.rows.every(row => row.owner === 'mailbox')).toBe(true);
      expect(w.trace.filter(item => item.startsWith('send '))).toEqual(
        Array.from({ length: count }, (_, i) => `send invented-${i}`),
      );
    });

test('an older unanswered handover blocks a move; unknown releases it, and remote sends never move locally', async () => {
  const w = world(2);
  const first = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(first.sendId, { ...first, attempts: [{ ...first.attempts[0]!, phase: 'handed' }] });
  expect(await w.make().movePrepared(true)).toBe(0);
  w.attempts.entries.set(first.sendId, { ...first, attempts: [{ ...first.attempts[0]!, phase: 'unknown' }] });
  expect(await w.make().movePrepared(true)).toBe(1);
  const remote = world(1);
  remote.remote();
  expect(await remote.make().movePrepared(true)).toBe(0);
  remote.rows.unshift(row('older'));
  expect(await remote.serial.runExclusive(() => remote.make().beforeHand('invented-0'))).toBe(false);
  expect(remote.rows[1]?.owner).toBe('tail');
});

test('a send accepted during the move follows the moved Mailbox row', async () => {
  const w = world(2);
  w.dispatch(async current => {
    expect((await w.make().accept(row('accepted-during-move'), true)).record.owner).toBe('mailbox');
    w.trace.push(`send ${current.sendId}`);
  });
  await w.make().movePrepared(true);
  expect(w.rows.find(row => row.sendId === 'accepted-during-move')?.owner).toBe('mailbox');
});

for (const handFirst of [true, false])
  test(`handover and transfer share one lane, handFirst=${handFirst}`, async () => {
    const w = world(1);
    let handed = 0;
    const hand = () =>
      w.serial.runExclusive(async () => {
        if (!(await w.make().beforeHand('invented-0'))) return;
        const entry = w.attempts.entries.get('invented-0')!;
        await w.attempts.put({ ...entry, attempts: [{ ...entry.attempts[0]!, phase: 'handed' }] });
        handed += 1;
      });
    if (handFirst) {
      await hand();
      await w.make().movePrepared(true);
    } else {
      await w.make().movePrepared(true);
      await hand();
    }
    expect(handed + w.trace.filter(item => item.startsWith('send ')).length).toBe(1);
    expect(handed).toBe(handFirst ? 1 : 0);
    if (handed === 1) expect(w.rows[0]?.owner).toBe('tail');
    else expect(w.rows[0]?.owner).toBe('mailbox');
  });

test('an older prepared Tail send cannot be overtaken when the attempt file lists newer moves first', async () => {
  const w = world(2);
  expect(await w.serial.runExclusive(() => w.make().beforeHand('invented-1'))).toBe(false);
  const first = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(first.sendId, { ...first, attempts: [{ ...first.attempts[0]!, phase: 'handed' }] });
  expect(await w.serial.runExclusive(() => w.make().beforeHand('invented-1'))).toBe(true);
  w.attempts.entries.delete(first.sendId);
  expect(await w.serial.runExclusive(() => w.make().beforeHand('invented-1'))).toBe(false);
});

test('a no-byte refusal returns immediately to Mailbox at the same row, without waiting for turn end', async () => {
  const w = world(1);
  const entry = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(entry.sendId, { ...entry, attempts: [{ ...entry.attempts[0]!, phase: 'refused' }] });
  expect(await w.make().returnRefused(entry.sendId)).toBe(true);
  expect(w.trace).toEqual(['move invented-0', 'send invented-0']);
  expect(await w.make().returnRefused(entry.sendId)).toBe(false);
  expect(w.rows[0]?.owner).toBe('mailbox');
});

test('unanswered, unknown, acknowledged, missing or remote attempts never take the refusal return', async () => {
  for (const phase of ['prepared', 'handed', 'unknown', 'acked', 'unconfirmed', 'proven'] as const) {
    const w = world(1);
    const entry = w.attempts.entries.get('invented-0')!;
    w.attempts.entries.set(entry.sendId, { ...entry, attempts: [{ ...entry.attempts[0]!, phase }] });
    expect(await w.make().returnRefused(entry.sendId)).toBe(false);
    expect(w.trace).toEqual([]);
  }
  const w = world(1);
  const entry = w.attempts.entries.get('invented-0')!;
  const refused = { ...entry, attempts: [{ ...entry.attempts[0]!, phase: 'refused' as const }] };
  w.attempts.entries.delete(entry.sendId);
  expect(await w.make().returnRefused(entry.sendId)).toBe(false);
  expect(await w.make().returnRefused('missing')).toBe(false);
  w.attempts.entries.set(entry.sendId, refused);
  w.remote();
  expect(await w.make().returnRefused(entry.sendId)).toBe(false);
});

test('fresh asynchronous machine reads cannot be mistaken for permission to move locally', async () => {
  const w = world(1);
  const owner = w.make(async () => false);
  expect(await owner.movePrepared(true)).toBe(0);
  w.rows.unshift(row('older-mailbox', 'mailbox'));
  expect(await w.serial.runExclusive(() => owner.beforeHand('invented-0'))).toBe(false);
  expect(w.rows[1]?.owner).toBe('tail');
  const entry = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(entry.sendId, { ...entry, attempts: [{ ...entry.attempts[0]!, phase: 'refused' }] });
  expect(await owner.returnRefused(entry.sendId)).toBe(false);
  expect(w.trace).toEqual([]);
});

test('a positive native refusal may return even after its start permission was consumed, and keeps that old mark', async () => {
  const w = world(1);
  const entry = w.attempts.entries.get('invented-0')!;
  w.attempts.entries.set(entry.sendId, {
    ...entry,
    attempts: [{ ...entry.attempts[0]!, phase: 'refused', execution: { started: true } }],
  });
  expect(await w.make().returnRefused(entry.sendId)).toBe(true);
  expect(w.attempts.entries.get(entry.sendId)?.attempts[0]?.execution).toEqual({ started: true });
  expect(w.trace).toEqual(['move invented-0', 'send invented-0']);
});

test('a refused younger send cannot pass an older unanswered hand; unknown releases its native return', async () => {
  const w = world(2);
  const a = w.attempts.entries.get('invented-0')!;
  const b = w.attempts.entries.get('invented-1')!;
  w.attempts.entries.set(a.sendId, { ...a, attempts: [{ ...a.attempts[0]!, phase: 'handed' }] });
  w.attempts.entries.set(b.sendId, { ...b, attempts: [{ ...b.attempts[0]!, phase: 'refused' }] });
  expect(await w.make().returnRefused(b.sendId)).toBe(false);
  w.attempts.entries.set(a.sendId, { ...a, attempts: [{ ...a.attempts[0]!, phase: 'unknown' }] });
  expect(await w.make().returnRefused(b.sendId)).toBe(true);
  expect(w.trace).toEqual(['move invented-1', 'send invented-1']);
});
