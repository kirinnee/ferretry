import { describe, expect, test } from 'bun:test';
import { createSseParser } from '../../../agent/providers/lib/sse.ts';

describe('createSseParser', () => {
  test('reads events across any chunk boundary, with names, comments and multi-line data', () => {
    const text = ': keep-alive\nevent: a\ndata: one\ndata: two\n\ndata: {"x":1}\n\n';
    for (const size of [1, 2, 3, 5, 100]) {
      const p = createSseParser();
      const events = [];
      for (let i = 0; i < text.length; i += size) events.push(...p.push(text.slice(i, i + size)));
      events.push(...p.flush());
      expect(events).toEqual([
        { event: 'a', data: 'one\ntwo' },
        { event: undefined, data: '{"x":1}' },
      ]);
    }
  });

  test('accepts \\r\\n and bare \\r line ends, even when \\r and \\n arrive in different chunks', () => {
    const p = createSseParser();
    const out = [...p.push('data: a\r'), ...p.push('\n\r'), ...p.push('\ndata: b\r\r')];
    expect(out).toEqual([
      { event: undefined, data: 'a' },
      { event: undefined, data: 'b' },
    ]);
  });

  test('flush returns an event that never got its blank line, and a field without a colon is an empty value', () => {
    const p = createSseParser();
    expect(p.push('data: tail')).toEqual([]);
    expect(p.flush()).toEqual([{ event: undefined, data: 'tail' }]);
    expect(p.flush()).toEqual([]);
    const q = createSseParser();
    expect(q.push('data\n\n')).toEqual([{ event: undefined, data: '' }]);
    expect(q.push('id: 5\nretry: 9\n\n')).toEqual([]);
  });
});
