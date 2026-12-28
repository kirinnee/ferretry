import { describe, expect, test } from 'bun:test';
import {
  WorkSearchQuerySchema,
  WorkSearchResponseSchema,
  workSearchBaseShape,
  workSearchCursor,
} from '../../../contract/index.ts';
import { BaseWorkSearchResponseSchema } from '../../support/base-wire-search.ts';

const parse = (input: Record<string, unknown>) => WorkSearchQuerySchema.safeParse(input);
const base = { q: 'relay', state: 'all' as const };
const AT = Date.parse('2026-10-30T10:00:00.000Z');

describe('the search query', () => {
  test('reads the old spellings: open is state open, task is the kind card; ask is every ask', () => {
    expect(parse({ q: 'x', open: true })).toMatchObject({
      success: true,
      data: { state: 'open', offset: 0, limit: 20 },
    });
    expect(parse({ q: 'x' })).toMatchObject({ success: true, data: { state: 'all' } });
    expect(parse({ q: 'x', kind: 'ask', state: 'closed' })).toMatchObject({
      success: true,
      data: { kind: 'ask', state: 'closed' },
    });
    expect(parse({ q: 'x', kind: 'ask' }).data).not.toHaveProperty('askKind');
    expect(parse({ q: 'x', kind: 'task' })).toMatchObject({ success: true, data: { kind: 'card' } });
    expect(parse({ q: 'x', open: true, state: 'open' })).toMatchObject({ success: true, data: { state: 'open' } });
    expect(parse({ q: 'x', open: false, state: 'closed' })).toMatchObject({ success: true, data: { state: 'closed' } });
  });

  test('reads topic and agenda as the asks of that kind of their own row (E22b), and a cursor belongs to its kind', () => {
    expect(parse({ q: 'x', kind: 'topic' })).toMatchObject({ success: true, data: { kind: 'ask', askKind: 'topic' } });
    expect(parse({ q: 'x', kind: 'agenda' })).toMatchObject({
      success: true,
      data: { kind: 'ask', askKind: 'agenda' },
    });
    const cursor = workSearchCursor({ q: 'x', kind: 'ask', askKind: 'topic', state: 'all' }, 20, AT);
    expect(parse({ q: 'x', kind: 'topic', cursor })).toMatchObject({ success: true, data: { offset: 20 } });
    expect(parse({ q: 'x', kind: 'agenda', cursor }).success).toBe(false);
    expect(parse({ q: 'x', kind: 'ask', cursor }).success).toBe(false);
  });

  test('refuses a kind that does not exist, and a state that contradicts open', () => {
    expect(parse({ q: 'x', kind: 'notice' }).success).toBe(false);
    expect(parse({ q: 'x', open: true, state: 'closed' }).success).toBe(false);
    expect(parse({ q: 'x', state: 'half' }).success).toBe(false);
  });

  test('keeps a topic whole: <ferret>/<ask id>, or the bare id read upper-case; the sign of an item names no topic', () => {
    expect(parse({ q: 'x', topic: 'lead/a12' })).toMatchObject({ success: true, data: { topic: 'lead/A12' } });
    expect(parse({ q: 'x', topic: 'a12' })).toMatchObject({ success: true, data: { topic: 'A12' } });
    for (const topic of ['^A12', '!A12', '&A12']) expect(parse({ q: 'x', topic }).success).toBe(false);
    expect(parse({ q: 'x', topic: 'F12' }).success).toBe(false);
    expect(parse({ q: 'x', topic: 'lead/' }).success).toBe(false);
  });

  test('accepts the cursor of its own search as the offset, and nothing else', () => {
    const cursor = workSearchCursor(base, 40, AT);
    expect(cursor).toMatch(/^40\.[0-9]+\.[0-9a-z]+$/u);
    expect(parse({ q: 'relay', cursor })).toMatchObject({ success: true, data: { offset: 40, asOf: AT } });
    // Another search's, a forged one, one past the furthest a search can reach and one given beside an offset are all refused.
    expect(parse({ q: 'quartz', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', state: 'open', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', all: true, cursor }).success).toBe(false);
    expect(parse({ q: 'relay', project: 'p', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', topic: 'lead/A1', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', kind: 'ask', cursor }).success).toBe(false);
    expect(parse({ q: 'relay', cursor: 'nonsense' }).success).toBe(false);
    expect(parse({ q: 'relay', cursor: `1000.${cursor.split('.').slice(1).join('.')}` }).success).toBe(false);
    // The instant it carries is part of what is verified: a cursor moved to another instant is not the daemon's.
    expect(parse({ q: 'relay', cursor: cursor.replace(String(AT), String(AT + 1)) }).success).toBe(false);
    // A cursor reaches every candidate of every store (600 today), past the 250 an `offset` may name.
    expect(parse({ q: 'relay', cursor: workSearchCursor(base, 580, AT) })).toMatchObject({
      success: true,
      data: { offset: 580 },
    });
    expect(parse({ q: 'relay', offset: 580 }).success).toBe(false);
    expect(parse({ q: 'relay', cursor, offset: 40 }).success).toBe(false);
  });

  test('names the same page the same way every time, and different pages differently', () => {
    expect(workSearchCursor(base, 20, AT)).toBe(workSearchCursor({ ...base }, 20, AT));
    expect(workSearchCursor(base, 20, AT)).not.toBe(workSearchCursor(base, 30, AT));
    expect(workSearchCursor(base, 20, AT)).not.toBe(workSearchCursor({ ...base, project: 'p' }, 20, AT));
    expect(workSearchCursor(base, 20, AT)).not.toBe(workSearchCursor(base, 20, AT + 1));
  });

  test('a first page has no instant of its own, and v is 2 or nothing', () => {
    expect(parse({ q: 'x' })).toMatchObject({ success: true });
    expect(parse({ q: 'x' }).data).not.toHaveProperty('asOf');
    expect(parse({ q: 'x', v: 2 })).toMatchObject({ success: true, data: { v: 2 } });
    expect(parse({ q: 'x', v: 1 }).success).toBe(false);
    expect(parse({ q: 'x', v: 3 }).success).toBe(false);
  });
});

describe('the answer a caller that did not ask for v=2 gets', () => {
  const hit = {
    kind: 'card',
    id: 'F1',
    project: 'p',
    ferret: null,
    title: 'Marigold plan',
    state: 'open',
    standing: 'Todo',
    updatedAt: '2026-10-30T10:00:00.000Z',
    match: { field: 'title', line: 'Marigold plan' },
    score: 10,
  };
  const full = WorkSearchResponseSchema.parse({
    hits: [hit],
    total: 21,
    indexed: { cards: 21, asks: 0 },
    olderHidden: 2,
    more: true,
    truncated: true,
    partial: true,
    building: true,
    next: '1.2.abc',
  });

  test('is exactly the keys the base parser knows, which refuses the full answer', () => {
    expect(BaseWorkSearchResponseSchema.safeParse(full).success).toBe(false);
    const shaped = workSearchBaseShape(full);
    expect(Object.keys(shaped).toSorted()).toEqual(['hits', 'indexed', 'olderHidden', 'total']);
    expect(BaseWorkSearchResponseSchema.safeParse(shaped).success).toBe(true);
    expect(WorkSearchResponseSchema.safeParse(shaped).success).toBe(true);
  });

  test('leaves olderHidden out when the search said nothing of it', () => {
    const { olderHidden: _older, ...without } = full;
    expect(Object.keys(workSearchBaseShape(without)).toSorted()).toEqual(['hits', 'indexed', 'total']);
  });
});
