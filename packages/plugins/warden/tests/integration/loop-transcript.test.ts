import { expect, test } from 'bun:test';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { readToolLoop } from '../../daemon/adapters/loop-transcript.ts';
import { codexFailures, failures, LOOP_NOW } from '../support/loop-events.ts';

test('the transcript adapter requests a bounded strict masked tail', async () => {
  const conversation = {
    transcriptEvents: async (id: string, options: unknown) => {
      expect(id).toBe('f');
      expect(options).toEqual({ limit: 200, strict: true });
      return { ok: true, value: { events: failures(5, 'c', '[MASKED]') } };
    },
  };
  const read = await readToolLoop(conversation as never, 'f', LOOP_NOW - 2000, LOOP_NOW);
  expect(read.kind).toBe('loop');
  if (read.kind !== 'loop') throw Error('missing verdict');
  expect(read.latest.step).toContain('[MASKED]');
  expect(read.latest.hash).toMatch(/^[a-f0-9]{64}$/u);
  const previous = { ...read.latest, key: 'a'.repeat(64), generation: 1, turnId: 'turn', told: true };
  expect(await readToolLoop(conversation as never, 'f', LOOP_NOW - 2000, LOOP_NOW, previous)).toMatchObject({
    kind: 'loop',
    continued: true,
    added: 0,
  });
});
test('a refused strict transcript gives no opinion', async () => {
  const conversation = { transcriptEvents: async () => ({ ok: false, error: { code: 'transcript_unreadable' } }) };
  expect(await readToolLoop(conversation as never, 'f', LOOP_NOW - 2000, LOOP_NOW)).toEqual({ kind: 'unknown' });
});
test('a thrown transcript read gives no opinion', async () => {
  const conversation: Pick<ConversationApi, 'transcriptEvents'> = {
    transcriptEvents: async () => {
      throw Error('unreadable');
    },
  };
  expect(await readToolLoop(conversation, 'f', LOOP_NOW - 2000, LOOP_NOW)).toEqual({ kind: 'unknown' });
});
test('a Codex ferret reads the same bounded strict tail through the Codex reading', async () => {
  const conversation = { transcriptEvents: async () => ({ ok: true, value: { events: codexFailures() } }) };
  expect(
    await readToolLoop(conversation as never, 'f', LOOP_NOW - 2000, LOOP_NOW, undefined, 'shell-text'),
  ).toMatchObject({
    kind: 'loop',
    latest: { firstCallId: 'c0', count: 5 },
  });
  expect(await readToolLoop(conversation as never, 'f', LOOP_NOW - 2000, LOOP_NOW)).toEqual({ kind: 'unknown' });
});
