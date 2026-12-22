import { describe, expect, it } from 'bun:test';
import { decodeCursor, MAX_STARTS } from '../../../tail/lib/cursor.ts';
import { bytesOf, line, read } from './support.ts';

const SECRET = 'sk-live-TOPSECRET-4242';
const started = (id: string, at: string, name = 'Bash') => ({
  type: 'call-started',
  sessionId: 's',
  timestamp: at,
  toolUseId: id,
  name,
  input: { command: `curl -H "Authorization: ${SECRET}"` },
});
const result = (id: string, at: string) =>
  line('user', {
    timestamp: at,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });

describe('Claude `call-started`: when a command really began, handed on with its result', () => {
  it('puts the time on the result, in one read or across two, and never carries the input', () => {
    const both = read(bytesOf(started('t1', '2026-12-02T09:00:01.250Z'), result('t1', '2026-12-02T09:00:09.000Z')));
    expect<unknown>(both.records.map(r => [r.kind, r.startedAt])).toEqual([
      ['tool-result', '2026-12-02T09:00:01.250Z'],
    ]);
    expect(JSON.stringify(both)).not.toContain(SECRET);
    const first = read(bytesOf(started('t2', '2026-12-02T09:01:00.500Z')));
    expect<unknown>(first.records).toEqual([]);
    expect(first.cursor).not.toContain(SECRET);
    const bytes = bytesOf(result('t2', '2026-12-02T09:01:05.000Z'));
    const second = read(bytes, { from: first.consumed, cursor: first.cursor });
    expect<unknown>(second.records[0]?.startedAt).toBe('2026-12-02T09:01:00.500Z');
    expect(decodeCursor(second.cursor)?.started).toBeUndefined(); // answered: nothing left to keep
    expect<unknown>(read(bytesOf(result('t3', '2026-12-02T09:02:00.000Z'))).records[0]).not.toHaveProperty('startedAt');
  });
  it('keeps at most 64 open starts, the oldest going, and still loads a cursor written before the field', () => {
    const many = Array.from({ length: MAX_STARTS + 5 }, (_, i) => started(`t${i}`, '2026-12-02T09:00:00.000Z'));
    expect(decodeCursor(read(bytesOf(...many)).cursor)?.started).toHaveLength(MAX_STARTS);
    expect(decodeCursor(read(bytesOf(...many)).cursor)?.started?.[0]?.[0]).toBe('t5');
    const plain = read(bytesOf(line('user', { message: { role: 'user', content: 'hi' } })));
    expect(decodeCursor(plain.cursor)?.started).toBeUndefined();
    const next = read(bytesOf(result('t1', '2026-12-02T09:00:09.000Z')), {
      from: plain.consumed,
      cursor: plain.cursor,
    });
    expect<unknown>(next.gaps).toEqual([]);
  });
});
