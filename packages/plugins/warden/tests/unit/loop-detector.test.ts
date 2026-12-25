import { expect, test } from 'bun:test';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { inspectToolLoop } from '../../daemon/lib/loop-detector.ts';
import { failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';
type ToolInput = Extract<TranscriptEvent, { kind: 'tool-call' }>['call']['input'];
const inspect = (
  events: TranscriptEvent[],
  since = LOOP_NOW - 60000,
  now = LOOP_NOW,
  previous?: { cursor: string; hash: string },
) => inspectToolLoop(events, since, now, previous);

test('five exact structured failures identify the first stable record and bounded masked step', () => {
  const read = inspect(failures(5, 'c', '[MASKED]'));
  expect(read).toMatchObject({
    kind: 'loop',
    continued: false,
    added: 5,
    latest: {
      firstId: 'message-c0',
      firstCallId: 'c0',
      cursor: 'c4',
      count: 5,
      since: loopIso(LOOP_NOW - 1000),
    },
  });
  if (read.kind !== 'loop') throw Error('missing loop');
  expect(read.latest.hash).toMatch(/^[a-f0-9]{64}$/u);
  expect(read.latest.step).toContain('[MASKED]');
  const long = inspect(failures(5, 'long', 'x'.repeat(3000), 'e'.repeat(30000)));
  if (long.kind !== 'loop') throw Error('missing long loop');
  expect(long.latest.step.length).toBe(64);
  expect(JSON.stringify(long)).not.toContain('e'.repeat(100));
});
test.each([0, 1, 4])('%i complete failures are insufficient', count => {
  expect(inspect(failures(count))).toEqual({ kind: 'clear' });
});
test.each(['success', 'input', 'error', 'content', 'user'] as const)('%s ends a run immediately', kind => {
  const events = failures();
  if (kind === 'user') events.push({ kind: 'message', role: 'user', text: 'new turn' });
  else {
    const next = failures(1, 'next', kind === 'input' ? 'other' : 'false', kind === 'error' ? 'other' : 'exit 1');
    if (kind === 'success' || kind === 'content') {
      const result = next[1]! as Extract<TranscriptEvent, { kind: 'tool-result' }>;
      next[1] = { ...result, result: { ...result.result, isError: kind !== 'success', content: 'other' } };
    }
    events.push(...next);
  }
  expect(inspect(events)).toEqual({ kind: 'clear' });
});
test('an assistant message leaves the run intact but a user message before fresh calls starts another', () => {
  const events = failures();
  events.push({ kind: 'message', role: 'assistant', text: 'thinking' });
  expect(inspect(events).kind).toBe('loop');
  events.push({ kind: 'message', role: 'user', text: 'again' }, ...failures(5, 'fresh'));
  expect(inspect(events)).toMatchObject({ kind: 'loop', latest: { firstCallId: 'fresh0' } });
});
test.each([
  'since',
  'now',
  'missing-time',
  'future',
  'missing-id',
  'long-id',
  'empty-id',
  'bad-call-role',
  'bad-result-role',
  'duplicate-call',
  'duplicate-result',
  'orphan',
  'pending',
  'backwards',
  'stale',
  'clipped-input',
  'clipped-error',
] as const)('%s cannot establish a loop', kind => {
  const events = failures();
  const call = events[0]! as Extract<TranscriptEvent, { kind: 'tool-call' }>;
  let since = LOOP_NOW - 60000,
    now = LOOP_NOW;
  if (kind === 'since') since = NaN;
  if (kind === 'now') now = NaN;
  if (kind === 'missing-time') delete events[0]!.timestamp;
  if (kind === 'future') events[0]!.timestamp = loopIso(LOOP_NOW + 1);
  if (kind === 'missing-id') delete call.messageId;
  if (kind === 'long-id') call.messageId = 'x'.repeat(257);
  if (kind === 'empty-id') call.messageId = '';
  if (kind === 'bad-call-role') events[0]!.role = 'user';
  if (kind === 'bad-result-role') events[1]!.role = 'assistant';
  if (kind === 'duplicate-call') events.splice(1, 0, events[0]!);
  if (kind === 'duplicate-result') events.splice(2, 0, events[1]!);
  if (kind === 'orphan') events.shift();
  if (kind === 'pending') events.pop();
  if (kind === 'backwards') events[1]!.timestamp = loopIso(LOOP_NOW - 2000);
  if (kind === 'stale') now += 61000;
  if (kind === 'clipped-input') events.splice(0, events.length, ...failures(5, 'c', '[input clipped]'));
  if (kind === 'clipped-error')
    events.splice(0, events.length, ...failures(5, 'c', 'false', '[truncated: 99 more characters]'));
  expect(inspect(events, since, now)).toEqual({ kind: 'unknown' });
});
test('records before this turn do not contribute', () => {
  expect(inspect(failures(), LOOP_NOW - 100)).toEqual({ kind: 'clear' });
});
test('continuity preserves an original episode through a rolling tail', () => {
  const events = failures();
  const first = inspect(events);
  if (first.kind !== 'loop') throw Error('missing loop');
  const previous = { cursor: 'c4', hash: first.latest.hash };
  expect(inspect(events, undefined, undefined, previous)).toMatchObject({ kind: 'loop', continued: true, added: 0 });
  const tail = [...events.slice(-2), ...failures(2, 'more')];
  expect(inspect(tail, undefined, undefined, previous)).toMatchObject({ kind: 'loop', continued: true, added: 2 });
  expect(inspect(failures(5, 'unseen'), undefined, undefined, previous)).toEqual({ kind: 'unknown' });
  expect(inspect([], undefined, undefined, previous)).toEqual({ kind: 'unknown' });
  expect(inspect([...events, ...failures(5, 'other', 'other')], undefined, undefined, previous)).toMatchObject({
    kind: 'loop',
    continued: false,
    latest: { firstCallId: 'other0' },
  });
});

test('input whitespace, numbers and object order remain exact evidence', () => {
  const inputs: ToolInput[] = [{ command: 'false ' }, { command: 'false', n: 1 }, { n: 1, command: 'false' }];
  for (const input of inputs) {
    const events = failures();
    const next = failures(1, 'next');
    const call = next[0]! as Extract<TranscriptEvent, { kind: 'tool-call' }>;
    call.call.input = input;
    expect(inspect([...events, ...next])).toEqual({ kind: 'clear' });
  }
  const events = failures();
  for (const event of events) if (event.kind === 'tool-call') event.call.input = { a: 1, b: 2 };
  const next = failures(1, 'next');
  (next[0]! as Extract<TranscriptEvent, { kind: 'tool-call' }>).call.input = { b: 2, a: 1 };
  expect(inspect([...events, ...next])).toEqual({ kind: 'clear' });
});
test('a look that begins in the middle of a call still finds five failures after it: the skipped call’s result is no orphan', () => {
  const middle: TranscriptEvent[] = [
    {
      kind: 'tool-call',
      role: 'assistant',
      messageId: 'message-mid',
      timestamp: loopIso(LOOP_NOW - 5000),
      call: { id: 'mid', name: 'Bash', input: { command: 'sleep 3' } },
    },
    {
      kind: 'tool-result',
      role: 'tool',
      timestamp: loopIso(LOOP_NOW - 3000),
      result: { callId: 'mid', isError: false, text: 'done', content: 'done' },
    },
  ];
  expect(inspect([...middle, ...failures(5)], LOOP_NOW - 4000).kind).toBe('loop');
});
