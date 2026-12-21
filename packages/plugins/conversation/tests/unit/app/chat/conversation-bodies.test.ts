import { expect, test } from 'bun:test';
import { ConversationBodies } from '../../../../app/chat/conversation-bodies.ts';
import type { ChatLogRow } from '../../../../app/chat/conversation-rows.ts';

const row: ChatLogRow = {
  id: 'a',
  version: { epoch: 1, seq: 2 },
  kind: 'assistant-text',
  text: 'Invented start',
  clipped: true,
};

test('only three whole bodies run together and a row scrolled away cancels its queued read', async () => {
  const started: string[] = [];
  const finish = new Map<string, (answer: { row: ChatLogRow }) => void>();
  const bodies = new ConversationBodies(async id => {
    started.push(id);
    return await new Promise(resolve => {
      finish.set(id, resolve);
    });
  });
  const rows = Array.from({ length: 6 }, (_, i) => ({ ...row, id: String(i) }));
  const pending = rows.map(row => bodies.load(row));
  expect(started).toEqual(['0', '1', '2']);
  bodies.cancel('3');
  finish.get('0')!({ row: rows[0]! });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(started).toEqual(['0', '1', '2', '4']);
  bodies.stop();
  for (const id of ['1', '2', '4']) finish.get(id)!({ row: rows[Number(id)]! });
  await Promise.all(pending);
  expect(started).not.toContain('3');
  expect(started).not.toContain('5');
});

test('coalesces a whole-record read and replaces only that version', async () => {
  let calls = 0;
  const bodies = new ConversationBodies(async () => {
    calls++;
    return { row: { ...row, text: 'Invented complete words', clipped: undefined } };
  });
  const first = bodies.load(row);
  expect(bodies.load(row)).toBe(first);
  expect(bodies.get().states.get('a')).toEqual({ kind: 'loading' });
  await first;
  expect(bodies.overlay([row])[0]?.text).toBe('Invented complete words');
  expect(bodies.overlay([{ ...row, version: { epoch: 2, seq: 2 } }])[0]?.text).toBe('Invented start');
  expect(calls).toBe(1);
});

test('a failed body can be retried and an answer for another record is refused', async () => {
  let fail = true;
  const bodies = new ConversationBodies(async () => {
    if (fail) return { row: { ...row, id: 'other' } };
    return { row };
  });
  await bodies.load(row);
  expect(bodies.get().states.get('a')?.kind).toBe('failed');
  fail = false;
  await bodies.load(row);
  expect(bodies.get().states.has('a')).toBe(false);
});

test('an unmounted owner never takes a late answer and a shortened stored record says so', async () => {
  let finish!: (answer: { row: ChatLogRow }) => void;
  const bodies = new ConversationBodies(
    async () =>
      await new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = bodies.load(row);
  bodies.stop();
  finish({ row: { ...row, text: 'Late invented words' } });
  await pending;
  expect(bodies.overlay([row])[0]?.text).toBe('Invented start');
  const short = new ConversationBodies(async () => ({ row: { ...row, clippedFrom: 200_000 } }));
  await short.load(row);
  expect(short.get().states.get('a')).toEqual({ kind: 'shortened', length: 200_000 });
});

test('a rest indicator leaving cannot cancel a queued result still held by a mounted Pack consumer', async () => {
  const started: string[] = [];
  const finish = new Map<string, (answer: { row: ChatLogRow }) => void>();
  const bodies = new ConversationBodies(async id => {
    started.push(id);
    return await new Promise(resolve => finish.set(id, resolve));
  });
  const rows = Array.from({ length: 4 }, (_, i) => ({ ...row, id: String(i) }));
  const active = rows.slice(0, 3).map(row => bodies.load(row));
  const pack = Symbol('pack'),
    indicator = Symbol('rest');
  const pending = bodies.load(rows[3]!, pack);
  bodies.cancel('3', indicator);
  finish.get('0')!({ row: rows[0]! });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  try {
    expect(started).toEqual(['0', '1', '2', '3']);
  } finally {
    bodies.stop();
    for (const id of ['1', '2', '3']) finish.get(id)?.({ row: rows[Number(id)]! });
    await Promise.all([...active, pending]);
  }
});

test('a capped whole result keeps a visible read-limit state', async () => {
  const bodies = new ConversationBodies(async () => ({ row: { ...row, clipped: undefined, shortened: true } }));
  await bodies.load(row);
  expect(bodies.get().states.get(row.id)?.kind).toBe('limited');
});
