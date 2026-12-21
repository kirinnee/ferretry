import { describe, expect, it } from 'bun:test';
import { bytesOf, event, read } from './support.ts';

describe('Copilot tail: a session error is a record', () => {
  it('carries the harness words, keyed by the event id, and leaves the turn and the count of unread lines alone', () => {
    const out = read(bytesOf(event('e1', 'session.error', { message: 'Rate limit reached' })));
    expect<unknown>(out.records).toEqual([
      { recordId: 'e1', kind: 'error', text: 'Rate limit reached', at: expect.any(String) },
    ]);
    expect<unknown>(out.registers).toEqual([]);
    expect<unknown>(out.gaps).toEqual([]);
  });

  it('an error event without words is set aside, never counted as unreadable and never a record', () => {
    const out = read(bytesOf(event('e2', 'session.error', {}), event('e3', 'session.error', { message: '' })));
    expect<unknown>(out.records).toEqual([]);
    expect<unknown>(out.cursor).toContain('"k":0');
  });

  it('reading the same bytes twice gives the same record', () => {
    const bytes = bytesOf(event('e1', 'session.error', { message: 'Rate limit reached' }));
    expect<unknown>(read(bytes).records).toEqual(read(bytes).records);
  });
});
