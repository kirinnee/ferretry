import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE } from '../../../contract/index.ts';
import { ClaudeTranscriptParser } from '../../../daemon/reader/lib/transcript/claude.ts';
import { buildReading } from '../../../daemon/reading.ts';
import { memoryStatePort } from '../../support/state.ts';

/**
 * `ConversationApi.openWork` THROUGH THE REAL READER, on a real Claude-shaped transcript file read by bytes: the limit of the read
 * counts the parser's raw records (reasoning and usage lines included) while the events it returns are fewer, and a file wider
 * than the read's window is never read from its start. A cut read must never say `none`.
 */

const F = ferretId('f');
const at = '2026-12-20T01:00:00Z';
const line = (record: unknown): string => `${JSON.stringify(record)}\n`;
let n = 0;
const uuid = (): string => {
  n += 1;
  return `rec-${n}`;
};
const assistant = (content: unknown[], messageId = `msg-${n + 1}`): string =>
  line({ type: 'assistant', uuid: uuid(), timestamp: at, message: { id: messageId, role: 'assistant', content } });
const said = (text: string): string => assistant([{ type: 'text', text }]);
const thought = (): string => assistant([{ type: 'thinking', thinking: 'hm' }]);
const call = (id: string, name: string, input: unknown): string => assistant([{ type: 'tool_use', id, name, input }]);
const result = (id: string, text: string): string =>
  line({
    type: 'user',
    uuid: uuid(),
    timestamp: at,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  });
const asked = (text: string): string =>
  line({ type: 'user', uuid: uuid(), timestamp: at, message: { role: 'user', content: text } });
const background = (id: string, task: string): string =>
  call(id, 'Bash', { command: 'bun test', run_in_background: true }) +
  result(id, `Command running in background with ID: ${task}. Output is being written to: /tmp/${task}.output`);
const ended = (task: string): string =>
  asked(
    `<task-notification><task-id>${task}</task-id><status>completed</status><summary>Background command completed (exit code 0)</summary></task-notification>`,
  );

async function openWorkOf(file: string): Promise<unknown> {
  const bytes = new TextEncoder().encode(file);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: F, harness: 'claude', state: 'idle' });
  Object.assign(ferrets, {
    reading: async () => ({
      transcriptBytes: async () => ({
        format: 'claude',
        file: 'checked-file',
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
    clock: fixedClock(at),
    config: { file: () => undefined },
    redaction: {
      read: async (fn: (scrub: { text: (s: string) => string }) => Promise<unknown>) =>
        await fn({ text: (s: string) => s }),
    },
    log: { warn: () => {} },
  } as never;
  const reading = buildReading({
    kernel,
    ferrets,
    asks: {} as never,
    onKept: () => {},
    parsers: () => [new ClaudeTranscriptParser()],
  });
  try {
    return await reading.api.openWork?.(F);
  } finally {
    reading.stop();
  }
}

test('a whole small transcript with a background command that ended says none (the control)', async () => {
  const file = asked('run the tests') + background('b1', 'bx1') + said('waiting') + ended('bx1') + said('all passed');
  expect(await openWorkOf(file)).toBe('none');
});

test('the same transcript without the end report says open', async () => {
  const file = asked('run the tests') + background('b1', 'bx1') + said('waiting');
  expect(await openWorkOf(file)).toBe('open');
});

test('a background start, then 2,100 raw records the events view drops, says open: the read was cut and cannot see the start', async () => {
  const file =
    asked('run the tests') + background('b1', 'bx1') + said('waiting') + thought().repeat(2_100) + said('still here');
  expect(await openWorkOf(file)).toBe('open');
});

test('a file wider than the read window (over 8 MB, 300 events) says open, with the background start outside it', async () => {
  const big = 'x'.repeat(32_000);
  const file = asked('run the tests') + background('b1', 'bx1') + Array.from({ length: 300 }, () => said(big)).join('');
  expect(file.length).toBeGreaterThan(9 * 1024 * 1024);
  expect(await openWorkOf(file)).toBe('open');
});

test('a file wider than the read window with no background start at all still says open: nothing proves the start is not outside', async () => {
  const big = 'y'.repeat(32_000);
  const file = asked('hello') + Array.from({ length: 300 }, () => said(big)).join('');
  expect(file.length).toBeGreaterThan(9 * 1024 * 1024);
  expect(await openWorkOf(file)).toBe('open');
});
