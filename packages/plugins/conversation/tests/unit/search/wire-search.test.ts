import { describe, expect, test } from 'bun:test';
import { WorkSearchQuerySchema, workSearchCursor } from '../../../contract/index.ts';

const parse = (input: Record<string, unknown>) => WorkSearchQuerySchema.safeParse(input);
const base = { q: 'relay', state: 'all' as const };

describe('the search query', () => {
  test('reads the old spellings: open is state open, task and agenda are the kinds card and ask', () => {
    expect(parse({ q: 'x', open: true })).toMatchObject({
      success: true,
      data: { state: 'open', offset: 0, limit: 20 },
    });
    expect(parse({ q: 'x' })).toMatchObject({ success: true, data: { state: 'all' } });
    expect(parse({ q: 'x', kind: 'agenda', state: 'closed' })).toMatchObject({
      success: true,
      data: { kind: 'ask', state: 'closed' },
    });
    expect(parse({ q: 'x', kind: 'task' })).toMatchObject({ success: true, data: { kind: 'card' } });
    expect(parse({ q: 'x', open: true, state: 'open' })).toMatchObject({ success: true, data: { state: 'open' } });
    expect(parse({ q: 'x', open: false, state: 'closed' })).toMatchObject({ success: true, data: { state: 'closed' } });
  });

  test('refuses a kind that does not exist today, and a state that contradicts open', () => {
    expect(parse({ q: 'x', kind: 'topic' }).success).toBe(false);
    expect(parse({ q: 'x', open: true, state: 'closed' }).success).toBe(false);
    expect(parse({ q: 'x', state: 'half' }).success).toBe(false);
  });

  test('keeps a topic whole: <ferret>/<ask id>, or the bare id read upper-case without its sigil', () => {
    expect(parse({ q: 'x', topic: 'lead/a12' })).toMatchObject({ success: true, data: { topic: 'lead/A12' } });
    expect(parse({ q: 'x', topic: '^a12' })).toMatchObject({ success: true, data: { topic: 'A12' } });
    expect(parse({ q: 'x', topic: '!A12' })).toMatchObject({ success: true, data: { topic: 'A12' } });
    expect(parse({ q: 'x', topic: 'F12' }).success).toBe(false);
    expect(parse({ q: 'x', topic: 'lead/' }).success).toBe(false);
  });

  test('accepts the cursor of its own search as the offset, and nothing else', () => {
    const cursor = workSearchCursor(base, 40);
    expect(cursor).toMatch(/^40\.[0-9a-z]+$/u);
    expect(parse({ q: 'relay', cursor })).toMatchObject({ success: true, data: { offset: 40 } });
    // Another search's, a forged one, one past the furthest a search can reach and one given beside an offset are all refused.
    expect(parse({ q: 'quartz', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', state: 'open', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', all: true, cursor }).success).toBe(false);
    expect(parse({ q: 'relay', project: 'p', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', topic: 'lead/A1', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', kind: 'ask', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', cursor: 'nonsense' }).success).toBe(false);
    expect(parse({ q: 'relay', cursor: `1000.${cursor.split('.')[1] as string}` }).success).toBe(false);
    // A cursor reaches every candidate of every store (600 today), past the 250 an `offset` may name.
    expect(parse({ q: 'relay', cursor: workSearchCursor(base, 580) })).toMatchObject({
      success: true,
      data: { offset: 580 },
    });
    expect(parse({ q: 'relay', offset: 580 }).success).toBe(false);
    expect(parse({ q: 'relay', cursor, offset: 40 }).success).toBe(false);
  });

  test('names the same page the same way every time, and different pages differently', () => {
    expect(workSearchCursor(base, 20)).toBe(workSearchCursor({ ...base }, 20));
    expect(workSearchCursor(base, 20)).not.toBe(workSearchCursor(base, 30));
    expect(workSearchCursor(base, 20)).not.toBe(workSearchCursor({ ...base, project: 'p' }, 20));
  });
});
