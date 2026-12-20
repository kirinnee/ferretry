import type { Instant } from '@ferretry/std';
import { expect, test } from 'bun:test';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { readToolLoop } from '../../daemon/adapters/loop-transcript.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 1000).toISOString() as Instant;

test('the transcript adapter reads the contract tail and forwards the exact input and error', async () => {
  const conversation = fakeConversation();
  conversation.setEvents(
    'f' as never,
    Array.from({ length: 5 }, (_, i) => [
      {
        kind: 'tool-call' as const,
        role: 'assistant' as const,
        timestamp: AT,
        call: { id: `c${i}`, name: 'Bash', input: { command: 'bun test' } },
      },
      {
        kind: 'tool-result' as const,
        role: 'tool' as const,
        timestamp: AT,
        result: { callId: `c${i}`, text: 'exit 1', content: 'exit 1', isError: true },
      },
    ]).flat(),
  );
  const read = await readToolLoop(conversation, 'f', NOW - 2000, NOW);
  expect(read.kind).toBe('loop');
  expect(read.latest?.error).toBe('exit 1');
  expect((await readToolLoop(conversation, 'f', NOW - 2000, NOW, NOW - 500)).kind).toBe('collecting');
});
test('a refused transcript gives no loop opinion', async () => {
  const conversation = {
    transcriptEvents: async () => ({ ok: false, error: { code: 'unreadable', reason: 'failed' } }),
  };
  expect(await readToolLoop(conversation as never, 'f', NOW - 2000, NOW)).toEqual({ kind: 'unknown' });
});
test('a failed transcript read gives no loop opinion', async () => {
  const conversation = {
    transcriptEvents: async () => {
      throw new Error('unreadable');
    },
  };
  expect(await readToolLoop(conversation, 'f', NOW - 2000, NOW)).toEqual({ kind: 'unknown' });
});

test.each([
  'missing',
  'queued',
  'unproven',
  'before',
  'future',
  'invalid',
  'accepted-invalid',
  'throw',
  'proven',
] as const)('only exact delivered transcript evidence starts counting: %s', async kind => {
  const record: { fate: string; acceptedAt: string; evidence: { observedAt: string; proof: string } } = {
    fate: kind === 'queued' ? 'queued' : 'delivered',
    acceptedAt: AT,
    evidence: { observedAt: AT, proof: 'normal-user-record' },
  };
  if (kind === 'proven') record.evidence.observedAt = new Date(NOW - 500).toISOString();
  if (kind === 'before') record.evidence.observedAt = new Date(NOW - 2000).toISOString();
  if (kind === 'future') record.evidence.observedAt = new Date(NOW + 1).toISOString();
  if (kind === 'invalid') record.evidence.observedAt = 'bad';
  if (kind === 'accepted-invalid') record.acceptedAt = 'bad';
  const conversation = {
    sendRecord: async () => {
      if (kind === 'throw') throw Error('unreadable');
      return kind === 'missing' ? undefined : kind === 'unproven' ? { ...record, evidence: undefined } : record;
    },
  };
  const { provenLoopNoteAt } = await import('../../daemon/adapters/loop-transcript.ts');
  expect(await provenLoopNoteAt(conversation as never, 'f', 'note', NOW)).toBe(
    kind === 'proven' ? new Date(NOW - 500).toISOString() : undefined,
  );
});
