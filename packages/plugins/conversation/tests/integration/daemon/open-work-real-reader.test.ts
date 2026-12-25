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
 * than the read's window is never read from its start. A cut read must never say `none`, unless it provably reaches back past the
 * ferret's last start, which is the time of its latest resume line less a margin: work begun before it died with its process.
 * Every record is one second after the one before it, so a record's number is its time.
 */

const F = ferretId('f');
const BASE = Date.parse('2026-12-20T01:00:00Z');
const timeOf = (index: number): string => new Date(BASE + index * 1000).toISOString();
const line = (record: unknown): string => `${JSON.stringify(record)}\n`;
let n = 0;
const next = (): { readonly uuid: string; readonly timestamp: string } => {
  n += 1;
  return { uuid: `rec-${n}`, timestamp: timeOf(n) };
};
const assistant = (content: unknown[]): string =>
  line({ type: 'assistant', ...next(), message: { id: `msg-${n}`, role: 'assistant', content } });
const said = (text: string): string => assistant([{ type: 'text', text }]);
const thought = (): string => assistant([{ type: 'thinking', thinking: 'hm' }]);
const thoughts = (count: number): string => Array.from({ length: count }, () => thought()).join('');
const call = (id: string, name: string, input: unknown): string => assistant([{ type: 'tool_use', id, name, input }]);
const result = (id: string, text: string): string =>
  line({
    type: 'user',
    ...next(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  });
const asked = (text: string): string => line({ type: 'user', ...next(), message: { role: 'user', content: text } });
const background = (id: string, task: string): string =>
  call(id, 'Bash', { command: 'bun test', run_in_background: true }) +
  result(id, `Command running in background with ID: ${task}. Output is being written to: /tmp/${task}.output`);
const ended = (task: string): string =>
  asked(
    `<task-notification><task-id>${task}</task-id><status>completed</status><summary>Background command completed (exit code 0)</summary></task-notification>`,
  );

/** What `openWork` answers for a transcript file, when the ferret's latest resume line stands at `resumedAt` (none when absent). */
async function openWorkOf(file: string, resumedAt?: string): Promise<unknown> {
  const bytes = new TextEncoder().encode(file);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: F, harness: 'claude', state: 'idle' });
  Object.assign(ferrets, {
    lastResumedAt: async () => resumedAt,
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
    clock: fixedClock('2026-12-20T01:00:00Z'),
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
  n = 0;
  const file = asked('run the tests') + background('b1', 'bx1') + said('waiting') + ended('bx1') + said('all passed');
  expect(await openWorkOf(file)).toBe('none');
});

test('the same transcript without the end report says open', async () => {
  n = 0;
  const file = asked('run the tests') + background('b1', 'bx1') + said('waiting');
  expect(await openWorkOf(file)).toBe('open');
});

test('a background start, then 2,100 raw records the events view drops, says open: the read was cut and cannot see the start', async () => {
  n = 0;
  const file =
    asked('run the tests') + background('b1', 'bx1') + said('waiting') + thoughts(2_100) + said('still here');
  expect(await openWorkOf(file)).toBe('open');
});

test('a file wider than the read window (over 8 MB, 300 events) says open, with the background start outside it', async () => {
  n = 0;
  const big = 'x'.repeat(32_000);
  const file = asked('run the tests') + background('b1', 'bx1') + Array.from({ length: 300 }, () => said(big)).join('');
  expect(file.length).toBeGreaterThan(9 * 1024 * 1024);
  expect(await openWorkOf(file)).toBe('open');
});

test('a file wider than the read window with no background start at all still says open: nothing proves the start is not outside', async () => {
  n = 0;
  const big = 'y'.repeat(32_000);
  const file = asked('hello') + Array.from({ length: 300 }, () => said(big)).join('');
  expect(file.length).toBeGreaterThan(9 * 1024 * 1024);
  expect(await openWorkOf(file)).toBe('open');
});

test('5,000 raw records with the last start inside the window and nothing open since says none: the old unended command died with its process', async () => {
  n = 0;
  const file = asked('go') + thoughts(3_497) + background('b1', 'bx1') + thoughts(1_498) + said('done');
  // The resume line stands 300 records after the real start: the margin of 5 minutes brings the start back to record 3,700.
  expect(await openWorkOf(file, timeOf(4_000))).toBe('none');
});

test('a background start AFTER the last start but before the window says open: the window does not reach back to the start', async () => {
  n = 0;
  const file = asked('go') + thoughts(197) + background('b1', 'bx1') + thoughts(4_800) + said('done');
  expect(await openWorkOf(file, timeOf(100))).toBe('open');
});

test('a daemon restart in between (no new resume line) leaves older background work OPEN, in a whole transcript', async () => {
  n = 0;
  const file = asked('go') + thoughts(49) + background('b1', 'bx1') + thoughts(50) + said('done');
  expect(await openWorkOf(file, timeOf(50))).toBe('open');
});

test('background work from before the last start is dead and ignored in a whole transcript', async () => {
  n = 0;
  const file = asked('go') + thoughts(18) + background('b1', 'bx1') + thoughts(450) + said('done');
  expect(await openWorkOf(file, timeOf(400))).toBe('none');
});

test('cut twice before a word was said since the last start: the older background run is NOT ignored (open), nothing was said after the resume line', async () => {
  n = 0;
  const file = asked('go') + background('b1', 'bx1') + said('waiting') + thoughts(996);
  expect(await openWorkOf(file, timeOf(1_000))).toBe('open');
});

test('the same with an own answer AFTER the resume line: the older run died with its process (none)', async () => {
  n = 0;
  const file = asked('go') + background('b1', 'bx1') + said('waiting') + thoughts(996) + said('after the restart');
  expect(await openWorkOf(file, timeOf(1_000))).toBe('none');
});

test('a finished ferret with a whole small transcript and no answer after the resume line is still none, as in commit 1', async () => {
  n = 0;
  const file = asked('go') + said('done');
  expect(await openWorkOf(file, timeOf(100))).toBe('none');
});

test('a /clear anywhere in the transcript says open: background work goes on in the file before it', async () => {
  n = 0;
  const file = asked('<command-name>/clear</command-name><command-message>clear</command-message>') + said('hello');
  expect(await openWorkOf(file)).toBe('open');
});
