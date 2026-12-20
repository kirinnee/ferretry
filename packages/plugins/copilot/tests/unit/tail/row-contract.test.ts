import { describe, expect, it } from 'bun:test';
import { bytesOf, event, readPlaced } from './support.ts';

describe('Copilot tail: the row contract', () => {
  it('every record carries the place of its line: where it starts in the file and its own bytes, never a path', () => {
    const first = event('e1', 'user.message', { content: 'hi' });
    const second = event('e2', 'assistant.message', { content: 'héllo' });
    const size = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
    const out = readPlaced(bytesOf(first, second), { from: 300 });
    expect<unknown>(out.records.map(record => [record.recordId, record.source])).toEqual([
      ['e1', { via: 'transcript', offset: 300, length: size(first) }],
      ['e2', { via: 'transcript', offset: 300 + size(first) + 1, length: size(second) }],
    ]);
  });

  it('an assistant line with a reply and a tool call gives both the same place', () => {
    const out = readPlaced(
      bytesOf(event('a1', 'assistant.message', { content: 'x', toolRequests: [{ toolCallId: 'c1', name: 'bash' }] })),
    );
    expect(out.records).toHaveLength(2);
    expect<unknown>(new Set(out.records.map(record => JSON.stringify(record.source))).size).toBe(1);
  });
});

describe('Copilot tail: a send proof comes with its record', () => {
  it('the user event gives its own id as the proof, beside its own record', () => {
    const out = readPlaced(bytesOf(event('e1', 'user.message', { content: 'hi' })));
    expect<unknown>(out.proofs).toEqual([{ key: 'e1', recordId: 'e1', via: 'transcript' }]);
    expect(out.records.map(record => record.recordId)).toEqual(['e1']);
  });
});
