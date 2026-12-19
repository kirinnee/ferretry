import { describe, expect, test } from 'bun:test';
import { MAX_COUNT } from '../../contract/index.ts';
import { FRESH_VIEW, reduce, type SessionEvent, type SessionView } from '../../daemon/lib/session.ts';

const AT = '2026-12-02T00:00:00.000Z';

describe('the session fold, on a compaction of the agent’s context', () => {
  test('commits one compaction record with the trigger, the counts either side and the agent’s position', () => {
    const { records } = reduce(FRESH_VIEW, {
      t: 'compaction',
      at: AT,
      seq: 7,
      compaction: { trigger: 'auto', tokensBefore: 90_000, tokensAfter: 12_000 },
    });
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'compaction', seq: 7, trigger: 'auto', tokensBefore: 90_000, tokensAfter: 12_000 },
    ]);
  });

  test('leaves out what the agent did not say: no counts, no position', () => {
    const { records } = reduce(FRESH_VIEW, { t: 'compaction', at: AT, compaction: { trigger: 'manual' } });
    expect(records).toEqual([{ v: 1, at: AT, kind: 'compaction', trigger: 'manual' }]);
  });

  test('keeps a count of zero, and bounds a count it must not store as sent', () => {
    const { records } = reduce(FRESH_VIEW, {
      t: 'compaction',
      at: AT,
      compaction: { trigger: 'overflow', tokensBefore: MAX_COUNT + 5_000, tokensAfter: 0 },
    });
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'compaction', trigger: 'overflow', tokensBefore: MAX_COUNT, tokensAfter: 0 },
    ]);
  });

  test('settles a message still being merged before the compaction, and moves the view on without changing its phase', () => {
    const busy: SessionView = {
      phase: 'busy',
      tool: 'Read',
      generation: 3,
      merging: { kind: 'assistant', text: 'half a thought', seq: 2, started: 1 },
    };
    const event: SessionEvent = { t: 'compaction', at: AT, seq: 3, compaction: { trigger: 'auto' } };
    const { view, records } = reduce(busy, event);
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'assistant', text: 'half a thought', seq: 2 },
      { v: 1, at: AT, kind: 'compaction', seq: 3, trigger: 'auto' },
    ]);
    expect(view).toEqual({ phase: 'busy', tool: 'Read', generation: 4, merging: undefined });
  });
});
