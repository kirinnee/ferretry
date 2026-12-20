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
  const short = new ConversationBodies(async () => ({ row, shortened: { length: 200_000 } }));
  await short.load(row);
  expect(short.get().states.get('a')).toEqual({ kind: 'shortened', length: 200_000 });
});
