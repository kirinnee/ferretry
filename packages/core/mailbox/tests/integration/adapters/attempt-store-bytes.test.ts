import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MAX_STATE_TAIL_BYTES } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStoreFull, FULL_SENTENCE } from '../../../daemon/adapters/attempt-store.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

const at = instantFromEpochMs(1_000);
const BODY = 'x'.repeat(237_600);

/** One valid typed send that reached the harness and was never proven: its word claim keeps its prose. */
const moves = (n: number): readonly SendEntry[] => {
  const base = { sendId: `invented-send-${n}`, text: BODY, matchWords: `words-${n}`, order: ['typed'] as const };
  const attempt = { n: 1, channel: 'typed' as const, typedText: BODY, typedWords: `words-${n}`, at };
  return [
    { ...base, attempts: [{ ...attempt, phase: 'prepared' }] },
    { ...base, words: `words-${n}`, attempts: [{ ...attempt, phase: 'handed', handedAt: at }] },
    { ...base, words: `words-${n}`, attempts: [{ ...attempt, phase: 'acked', handedAt: at }] },
    {
      ...base,
      words: `words-${n}`,
      attempts: [{ ...attempt, phase: 'unconfirmed', handedAt: at, reason: 'invented' }],
    },
  ];
};

const open = (folder: MemoryStateFolder, warned: string[] = []) =>
  new AttemptStores({
    state: folder.port([AttemptsFile]),
    purgeDone: async () => false,
    yieldToLoop: async () => undefined,
    warn: message => warned.push(message),
  });

test('121 valid 237,600-byte sends never grow the file past what a fresh reader accepts', async () => {
  const folder = new MemoryStateFolder();
  const store = await open(folder).open('a');
  const accepted: string[] = [];
  let refused = 0;
  for (let n = 0; n < 121; n += 1) {
    try {
      for (const move of moves(n)) await store.put(move);
      accepted.push(`invented-send-${n}`);
    } catch (error) {
      expect(error).toBeInstanceOf(AttemptStoreFull);
      expect((error as Error).message).toBe(FULL_SENTENCE);
      refused += 1;
    }
    const size = (await folder.port([AttemptsFile]).version(AttemptsFile, 'a'))?.size ?? 0;
    expect(size).toBeLessThan(MAX_STATE_TAIL_BYTES);
  }
  expect(accepted.length).toBeGreaterThan(20);
  expect(refused).toBeGreaterThan(0);
  expect(accepted.length + refused).toBe(121);
  const warned: string[] = [];
  const fresh = await open(folder, warned).open('a');
  expect(warned).toEqual([]);
  for (const sendId of accepted) expect((await fresh.get(sendId))?.text).toBe(BODY);
});

test('the store says up front, with a sentence, that it cannot take another long send', async () => {
  const folder = new MemoryStateFolder();
  const store = await open(folder).open('a');
  expect(store.refusal(BODY.length)).toBeUndefined();
  for (let n = 0; n < 121 && store.refusal(BODY.length * 2) === undefined; n += 1)
    for (const move of moves(n)) await store.put(move);
  expect(store.refusal(BODY.length * 2)).toBe(FULL_SENTENCE);
});

test('an intact file past the checked-read limit is recovered and rewritten, not reported as unreadable', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  // Every move of 40 sends is its own whole-entry line, as an unbounded writer left them.
  const entries = Array.from({ length: 40 }, (_, n) => moves(n)).flat();
  await state.write(AttemptsFile, entries as never, 'a');
  expect(((await state.version(AttemptsFile, 'a'))?.size ?? 0) > MAX_STATE_TAIL_BYTES).toBe(true);
  const warned: string[] = [];
  const store = await open(folder, warned).open('a');
  expect(warned).toEqual([]);
  expect((await store.get('invented-send-0'))?.text).toBe(BODY);
  expect(((await state.version(AttemptsFile, 'a'))?.size ?? 0) < MAX_STATE_TAIL_BYTES).toBe(true);
  expect(
    (
      await open(folder)
        .open('a')
        .then(fresh => fresh.get('invented-send-39'))
    )?.text,
  ).toBe(BODY);
});
