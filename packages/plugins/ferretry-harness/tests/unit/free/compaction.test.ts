import { describe, expect, test } from 'bun:test';
import type { ModelMessage } from '../../../contract/index.ts';
import { emergencyCompact, summaryText } from '../../../agent/modes/free/lib/emergency-compaction.ts';
import { toolRefs, userMessage } from '../../../agent/modes/free/lib/messages.ts';

const call = (i: number): ModelMessage => ({
  role: 'assistant',
  parts: [{ type: 'tool-call', id: `c${i}`, name: 'bash', input: { command: `cmd ${i}`, description: `Step ${i}` } }],
});
const result = (i: number): ModelMessage => ({ role: 'tool', callId: `c${i}`, text: `out ${i}` });

/** user, then n pairs of (call, result). */
const history = (n: number): ModelMessage[] => [
  userMessage('task'),
  ...Array.from({ length: n }, (_, i) => [call(i), result(i)]).flat(),
];

describe('emergency compaction: one note for the middle, the ends stay', () => {
  test('keeps the first message and the recent items; the middle becomes one note', () => {
    const items = history(20); // 41 items
    const c = emergencyCompact(items, '/h/log/outputs', '/h/.state/backup.json', 10);
    expect(c).not.toBeNull();
    expect(c?.items[0]).toBe(items[0] as ModelMessage);
    expect(c?.items.slice(2)).toEqual(items.slice(-10));
    expect(c?.replaced).toBe(41 - 1 - 10);
    const note = c?.items[1] as { role: string; content: string };
    expect(note.role).toBe('user');
    expect(note.content).toContain('emergency compaction');
    expect(note.content).toContain('/h/.state/backup.json');
    expect(note.content).toContain('/h/log/outputs');
  });

  test('a cut never separates a call from its result', () => {
    const items = history(20);
    for (const keep of [3, 4, 5, 6, 7, 8, 9, 10, 11]) {
      const c = emergencyCompact(items, '/o', '/b', keep);
      const tail = (c?.items ?? []).slice(2);
      const calls = new Set(tail.flatMap(i => toolRefs(i).calls));
      for (const id of tail.flatMap(i => toolRefs(i).results)) expect(calls.has(id)).toBe(true);
    }
  });

  test('a message with several calls stays whole, and so do its results', () => {
    const two: ModelMessage = {
      role: 'assistant',
      parts: [
        { type: 'native', wire: 'anthropic-messages', value: { type: 'thinking', signature: 's' } },
        { type: 'tool-call', id: 'a', name: 'bash', input: { command: 'x', description: 'one' } },
        { type: 'tool-call', id: 'b', name: 'bash', input: { command: 'y', description: 'two' } },
      ],
    };
    const items = [
      userMessage('t'),
      call(0),
      result(0),
      two,
      { role: 'tool', callId: 'a', text: 'o' } as ModelMessage,
      { role: 'tool', callId: 'b', text: 'o' } as ModelMessage,
      call(1),
      result(1),
    ];
    // keeping 4 would start at the first result of `two`: the cut moves back in front of `two`.
    const c = emergencyCompact(items, '/o', '/b', 4);
    expect(c?.items.slice(2)[0]).toBe(two);
  });

  test('nothing to cut: null', () => {
    expect(emergencyCompact(history(2), '/o', '/b', 12)).toBeNull();
    expect(emergencyCompact([userMessage('t')], '/o', '/b')).toBeNull();
  });
});

describe('the note is facts only', () => {
  test('lists the commands the model ran, oldest first, the last 40', () => {
    const replaced = history(45).slice(1);
    const text = summaryText(replaced, '/o', '/b');
    expect(text).toContain('(the last 40 of 45)');
    expect(text).toContain('- Step 44');
    expect(text).toContain('- Step 5\n');
    expect(text).not.toContain('- Step 4\n');
    expect(text.indexOf('Step 5')).toBeLessThan(text.indexOf('Step 44'));
  });

  test('without bash calls it says so', () => {
    expect(summaryText([userMessage('x')], '/o', '/b')).toContain('No bash commands were in them.');
  });

  test('a command without a description is shown on one line, cut at 120 characters', () => {
    const long: ModelMessage = {
      role: 'assistant',
      parts: [{ type: 'tool-call', id: 'z', name: 'bash', input: { command: `echo ${'a'.repeat(300)}\nsecond` } }],
    };
    const line =
      summaryText([long], '/o', '/b')
        .split('\n')
        .find(l => l.startsWith('- echo')) ?? '';
    expect(line).toEndWith('…');
    expect(Array.from(line).length).toBe(2 + 120 + 1);
  });
});
