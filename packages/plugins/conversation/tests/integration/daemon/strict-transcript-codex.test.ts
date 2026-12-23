/**
 * A Codex conversation as its rollout really looks: sealed thoughts, the tools offered to the model and an effort change between the
 * messages and calls. The strict read and the fork picker's rows must both serve it, and both must still refuse a broken record.
 */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE } from '../../../contract/index.ts';
import { CodexTranscriptParser } from '../../../daemon/reader/lib/transcript/codex.ts';
import { buildReading } from '../../../daemon/reading.ts';
import { memoryStatePort } from '../../support/state.ts';

const AT = '2026-12-20T01:00:00Z';
const item = (payload: object) => ({ timestamp: AT, type: 'response_item', payload });
const said = (role: 'user' | 'assistant', text: string) =>
  item({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
const sealed = (id: string) =>
  item({ type: 'reasoning', id, summary: [], content: null, encrypted_content: 'invented-sealed' });

const CONVERSATION: readonly object[] = [
  { timestamp: AT, type: 'session_meta', payload: { id: 'invented-thread' } },
  item({
    type: 'additional_tools',
    id: 'at-1',
    role: 'developer',
    tools: [{ type: 'namespace', name: 'invented', tools: [] }],
  }),
  said('user', 'run the check'),
  sealed('rs-1'),
  item({ type: 'function_call', name: 'exec_command', arguments: '{"cmd":"false"}', call_id: 'c1' }),
  item({ type: 'function_call_output', call_id: 'c1', output: 'boom' }),
  item({ type: 'configuration_update', reasoning: { effort: 'high' } }),
  sealed('rs-2'),
  said('assistant', 'it failed'),
];

async function readingOf(lines: readonly object[]) {
  const bytes = new TextEncoder().encode(`${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f'), harness: 'codex', state: 'working' });
  Object.assign(ferrets, {
    reading: async () => ({
      transcriptBytes: async () => ({
        format: 'codex',
        file: 'checked-rollout',
        size: bytes.length,
        mtimeMs: 1,
        read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
        stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
        close: async () => {},
      }),
    }),
  });
  const kernel = {
    state: memoryStatePort(CONVERSATION_STATE),
    clock: fixedClock(AT),
    config: { file: () => undefined },
    redaction: { read: async (fn: any) => await fn({ text: (s: string) => s }) },
    log: { warn: () => {} },
  } as never;
  const reading = buildReading({
    kernel,
    ferrets,
    asks: {} as never,
    onKept: () => {},
    parsers: () => [new CodexTranscriptParser()],
  });
  try {
    return {
      strict: await reading.api.transcriptEvents(ferretId('f'), { limit: 200, strict: true }),
      rows: await reading.api.transcript(ferretId('f')),
    };
  } finally {
    reading.stop();
  }
}

test('a real-shaped Codex conversation answers the strict read and the fork picker’s rows', async () => {
  const { strict, rows } = await readingOf(CONVERSATION);
  expect(strict).toMatchObject({ ok: true });
  expect(strict.ok && strict.value.events.map(event => event.kind)).toEqual([
    'message',
    'tool-call',
    'tool-result',
    'message',
  ]);
  expect(rows).toMatchObject({ ok: true });
  expect(rows.ok && rows.value.messages.map(row => row.text)).toEqual(['run the check', 'it failed']);
});

test('a thought that is neither readable nor sealed still refuses both', async () => {
  const { strict, rows } = await readingOf([...CONVERSATION, item({ type: 'reasoning', summary: [], content: null })]);
  expect(strict).toMatchObject({ ok: false, error: { code: 'transcript_unreadable' } });
  expect(rows).toMatchObject({ ok: false, error: { code: 'transcript_unreadable' } });
});

test('words between Codex sub-agents, open and sealed, refuse neither read and are never the person’s', async () => {
  const words = (text: string, ...more: object[]) =>
    item({
      type: 'agent_message',
      author: '/root/helper',
      recipient: '/root',
      content: [{ type: 'input_text', text }, ...more],
    });
  const { strict, rows } = await readingOf([
    ...CONVERSATION,
    words('Sender: /root/helper'),
    words('Sender: /root/helper', { type: 'encrypted_content', encrypted_content: 'invented-sealed' }),
  ]);
  expect(strict).toMatchObject({ ok: true });
  expect(rows.ok && rows.value.messages.map(row => [row.role, row.text])).toEqual([
    ['user', 'run the check'],
    ['assistant', 'it failed'],
    ['developer', 'Sender: /root/helper'],
    ['developer', 'Sender: /root/helper\n[encrypted by Codex]'],
  ]);
});
