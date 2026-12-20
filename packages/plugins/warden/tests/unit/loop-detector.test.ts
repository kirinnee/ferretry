import type { Instant } from '@ferretry/std';
import { expect, test } from 'bun:test';
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { inspectToolLoop, LOOP_REPEATS } from '../../daemon/lib/loop-detector.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  SINCE = NOW - 60000;
const stamp = (ms: number) => new Date(ms).toISOString() as Instant;
function call(id: string, input: unknown = { command: 'bun test' }, name = 'Bash', at = NOW - 10000): TranscriptEvent {
  return { kind: 'tool-call', role: 'assistant', timestamp: stamp(at), call: { id, name, input } } as TranscriptEvent;
}
function result(id: string, text = 'exit 1', isError = true, at = NOW - 5000): TranscriptEvent {
  return {
    kind: 'tool-result',
    role: 'tool',
    timestamp: stamp(at),
    result: { callId: id, text, isError, content: text },
  };
}
const pairs = (n = 5) => Array.from({ length: n }, (_, i) => [call(`c${i}`), result(`c${i}`)]).flat();
const read = (events: readonly TranscriptEvent[], since = SINCE, now = NOW, after?: number) =>
  inspectToolLoop(events, since, now, after);

test('five consecutive identical calls and byte-equal errors make one loop, never four', () => {
  expect(LOOP_REPEATS).toBe(5);
  for (let n = 0; n < 5; n++) expect(read(pairs(n)).kind).toBe('collecting');
  expect(read(pairs()).latest).toMatchObject({
    tool: 'Bash',
    call: '["Bash",{"command":"bun test"}]',
    error: '["exit 1","exit 1"]',
    repeats: 5,
    lastCallId: 'c4',
  });
  expect(read(pairs()).kind).toBe('loop');
  expect(read(pairs(6)).latest?.repeats).toBe(6);
});
test.each(['number', 'space', 'hex', 'time', 'case', 'input', 'order'] as const)(
  'a changing %s is not an exact loop',
  kind => {
    const events = pairs();
    if (kind === 'input') events[8] = call('c4', { command: 'bun test ' });
    else if (kind === 'case') events[8] = call('c4', { command: 'bun test' }, 'bash');
    else if (kind === 'order') {
      for (let i = 0; i < 5; i++) events[i * 2] = call(`c${i}`, i === 4 ? { b: 2, a: 1 } : { a: 1, b: 2 });
    } else
      events[9] = result(
        'c4',
        kind === 'number' ? 'exit 2' : kind === 'space' ? 'exit  1' : kind === 'hex' ? 'exit 0x01' : 'exit 1 at 12:00',
      );
    expect(read(events).kind).toBe('collecting');
  },
);
test('another call in the middle resets the run even when it never completed', () => {
  const events = pairs();
  events.splice(8, 0, call('other', { command: 'git status' }));
  expect(read(events).kind).toBe('collecting');
});
test('an unfinished newest call is no opinion about a completed loop', () => {
  expect(read([...pairs(), call('pending')]).kind).toBe('collecting');
});
test('a result in the wrong transcript role gives no loop opinion', () => {
  const events = pairs();
  events[9] = { ...result('c4'), role: 'assistant' };
  expect(read(events).kind).toBe('unknown');
});
test.each([0, 2, 4])('a successful call at position %s ends the failing run', index => {
  const events = pairs();
  events[index * 2 + 1] = result(`c${index}`, 'exit 1', false);
  expect(read(events).kind).toBe(index === 4 ? 'clear' : 'collecting');
});
test('calls are counted in call order, including out-of-order results', () => {
  const calls = Array.from({ length: 5 }, (_, i) => call(`c${i}`));
  const results = Array.from({ length: 5 }, (_, i) => result(`c${4 - i}`));
  expect(read([...calls, ...results]).kind).toBe('loop');
  calls[2] = call('c2', { command: 'other' });
  expect(read([...calls, ...results]).kind).toBe('collecting');
});
test('a new user turn and its timestamp boundary each reset the count', () => {
  const events = pairs();
  events.splice(8, 0, { kind: 'message', role: 'user', text: 'new turn' });
  expect(read(events).kind).toBe('collecting');
  const old = pairs();
  old[0] = call('c0', undefined, 'Bash', SINCE - 1000);
  old[1] = result('c0', 'exit 1', true, SINCE - 500);
  expect(read(old).kind).toBe('collecting');
});
test('assistant reasoning is not another tool call, and orphaned prefix results add nothing', () => {
  expect(read([result('old'), ...pairs(), { kind: 'message', role: 'assistant', text: 'thinking' }]).kind).toBe('loop');
  expect(read(pairs()).latest?.lastCallId).toBe('c4');
});
test.each([
  'missing',
  'invalid',
  'future',
  'role',
  'duplicate-call',
  'duplicate-result',
  'reversed-time',
  'stale',
] as const)('%s evidence gives no opinion', kind => {
  const events = pairs();
  if (kind === 'missing') events[0] = { ...call('c0'), timestamp: undefined };
  if (kind === 'invalid') events[9] = { ...result('c4'), timestamp: 'invalid' as Instant };
  if (kind === 'future') events[9] = result('c4', 'exit 1', true, NOW + 1);
  if (kind === 'role') events[0] = { ...call('c0'), role: 'user' };
  if (kind === 'duplicate-call') events[2] = call('c0');
  if (kind === 'duplicate-result') events.push(result('c4'));
  if (kind === 'reversed-time') events[9] = result('c4', 'exit 1', true, NOW - 11000);
  if (kind === 'stale') {
    for (let i = 0; i < 5; i++) {
      events[i * 2] = call(`c${i}`, undefined, 'Bash', NOW - 62000);
      events[i * 2 + 1] = result(`c${i}`, 'exit 1', true, NOW - 61000);
    }
  }
  expect(read(events, kind === 'stale' ? NOW - 100000 : SINCE).kind).toBe('unknown');
});
test('only calls after the prior action count toward the next rung', () => {
  expect(read(pairs(), SINCE, NOW, NOW - 6000).kind).toBe('collecting');
  expect(read(pairs(), SINCE, NOW, NOW - 11000).kind).toBe('loop');
  expect(read(pairs(), NaN).kind).toBe('unknown');
  expect(read(pairs(), SINCE, Infinity).kind).toBe('unknown');
});
test('result content without text is compared exactly, including object key order', () => {
  const events = pairs();
  for (let i = 0; i < 5; i++)
    events[i * 2 + 1] = {
      kind: 'tool-result',
      role: 'tool',
      timestamp: stamp(NOW - 5000),
      result: { callId: `c${i}`, isError: true, content: { code: 1, reason: 'no' } },
    };
  expect(read(events).kind).toBe('loop');
  events[9] = {
    kind: 'tool-result',
    role: 'tool',
    timestamp: stamp(NOW - 5000),
    result: { callId: 'c4', isError: true, content: { reason: 'no', code: 1 } },
  };
  expect(read(events).kind).toBe('collecting');
});
test('equal error text cannot conceal a different structured error payload', () => {
  const events = pairs();
  events[9] = {
    kind: 'tool-result',
    role: 'tool',
    timestamp: stamp(NOW - 5000),
    result: { callId: 'c4', text: 'exit 1', content: { exit: 2 }, isError: true },
  };
  expect(read(events).kind).toBe('collecting');
});

test.each(['success', 'other', 'error'] as const)(
  'an intermediate %s ends the existing episode even if five identical failures follow',
  kind => {
    const events = pairs();
    events.push(
      call('break', kind === 'other' ? { command: 'other' } : undefined, 'Bash', NOW - 4000),
      result('break', kind === 'error' ? 'different' : 'exit 1', kind !== 'success', NOW - 3000),
    );
    for (let i = 0; i < 5; i++)
      events.push(call(`new${i}`, undefined, 'Bash', NOW - 2000), result(`new${i}`, 'exit 1', true, NOW - 1000));
    expect(
      inspectToolLoop(events, SINCE, NOW, NOW - 4500, {
        call: '["Bash",{"command":"bun test"}]',
        error: '["exit 1","exit 1"]',
        cursor: 'c4',
      }).kind,
    ).toBe('clear');
  },
);

test.each(['input', 'error', 'content', 'tool-cap', 'base64'] as const)(
  'a clipped %s gives no loop opinion even when five prefixes match',
  kind => {
    const events = pairs();
    for (let i = 0; i < 5; i++) {
      if (kind === 'input') events[i * 2] = call(`c${i}`, { command: 'same prefix\n[truncated: 100 more characters]' });
      else if (kind === 'content')
        events[i * 2 + 1] = {
          kind: 'tool-result',
          role: 'tool',
          timestamp: stamp(NOW - 5000),
          result: {
            callId: `c${i}`,
            isError: true,
            content: { nested: ['same prefix\n[truncated: 100 more characters]'] },
          },
        };
      else
        events[i * 2 + 1] = result(
          `c${i}`,
          kind === 'error'
            ? 'same prefix\n[truncated: 100 more characters]'
            : kind === 'tool-cap'
              ? 'Warning: truncated output (original token count: 9999)'
              : '[base64 data: 65536 bytes at byte 123 of the transcript]',
        );
    }
    expect(read(events).kind).toBe('unknown');
  },
);
test('masking markers are equal data; the ordinary word truncated is not a clipping receipt', () => {
  for (const text of ['[REDACTED] failed', 'the database truncated the table']) {
    const events = pairs();
    for (let i = 0; i < 5; i++) events[i * 2 + 1] = result(`c${i}`, text);
    expect(read(events).kind).toBe('loop');
    expect(read(events).latest?.error).toBe(JSON.stringify([text, text]));
  }
});

test.each(['success', 'other', 'error'] as const)(
  'a same-millisecond intermediate %s ends the episode by transcript order',
  kind => {
    const events = pairs();
    events.push(
      call('break', kind === 'other' ? { command: 'other' } : undefined),
      result('break', kind === 'error' ? 'different' : 'exit 1', kind !== 'success'),
    );
    for (let i = 0; i < 5; i++) events.push(call(`again${i}`), result(`again${i}`));
    expect(
      inspectToolLoop(events, SINCE, NOW, undefined, {
        call: '["Bash",{"command":"bun test"}]',
        error: '["exit 1","exit 1"]',
        cursor: 'c4',
      }).kind,
    ).toBe('clear');
  },
);
test('a missing expected cursor cannot prove continuity even when the current tail looks identical', () => {
  expect(
    inspectToolLoop(pairs(), SINCE, NOW, undefined, {
      call: '["Bash",{"command":"bun test"}]',
      error: '["exit 1","exit 1"]',
      cursor: 'missing',
    }).kind,
  ).toBe('unknown');
});
