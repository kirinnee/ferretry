import { describe, expect, test } from 'bun:test';
import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { usagePageOf } from '../../../daemon/lib/context/usage-page.ts';

// A tool that keeps no transcript bytes reports its spend as turns; the fold reads them as ONE page of usage events, "a byte" being
// one turn, so a fold that read the first N asks for the rest from N.

const turn = (n: number, patch: Partial<TurnUsage> = {}): TurnUsage => ({
  turn: n,
  at: instantFromEpochMs(Date.UTC(2026, 11, 20, 9, n)),
  model: 'claude-sonnet-5-5',
  inputTokens: 1_000 * n,
  outputTokens: 10 * n,
  ...patch,
});

describe('the usage report of a tool, read as one page of events', () => {
  test('is one usage event per turn, with the cache counts and a request id of its own', () => {
    const page = usagePageOf([turn(1, { cacheReadTokens: 500, cacheWriteTokens: 40 }), turn(2)], {});
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value).toMatchObject({ from: 0, end: 2, size: 2, spendFromOffset: 0 });
    expect(page.value.events).toMatchObject([
      {
        kind: 'usage',
        offset: 0,
        input: 1_000,
        output: 10,
        cacheRead: 500,
        cacheWrite: 40,
        contextTokens: 1_540,
        model: 'claude-sonnet-5-5',
      },
      { kind: 'usage', offset: 1, input: 2_000, output: 20, cacheRead: 0, cacheWrite: 0 },
    ]);
    const ids = page.value.events.map(event => (event.kind === 'usage' ? event.messageId : undefined));
    expect(new Set(ids).size).toBe(2);
  });

  test('gives only the turns a report grew by, from the fold’s place', () => {
    const first = usagePageOf([turn(1), turn(2)], {});
    if (!first.ok) throw new Error('refused');
    const next = usagePageOf([turn(1), turn(2), turn(3)], {
      from: first.value.end,
      checkpoint: first.value.checkpoint,
    });
    expect(next.ok && next.value.events.map(event => event.offset)).toEqual([2]);
    expect(next.ok && next.value.end).toBe(3);
  });

  test('validates without parsing a turn when asked to', () => {
    const page = usagePageOf([turn(1), turn(2)], { from: 1, validateOnly: true, maxBytes: 1 });
    expect(page.ok && page.value.events).toEqual([]);
    expect(page.ok && page.value.end).toBe(1);
  });

  test('is refused as stale when its first turn changed or it is shorter than the fold’s place', () => {
    const first = usagePageOf([turn(1), turn(2)], {});
    if (!first.ok) throw new Error('refused');
    expect(usagePageOf([turn(9), turn(2)], { from: 1, checkpoint: first.value.checkpoint })).toMatchObject({
      ok: false,
      error: { code: 'log_cursor_stale' },
    });
    expect(usagePageOf([turn(1)], { from: 2, checkpoint: first.value.checkpoint })).toMatchObject({
      ok: false,
      error: { code: 'log_cursor_stale' },
    });
  });

  test('reads an empty report as no requests, not as a refusal', () => {
    const page = usagePageOf([], {});
    expect(page.ok && page.value).toMatchObject({ from: 0, end: 0, size: 0, events: [] });
  });
});

describe('a report that changed after it was read', () => {
  const read = (reports: readonly TurnUsage[]) => {
    const page = usagePageOf(reports, {});
    if (!page.ok) throw new Error('refused');
    return page.value;
  };
  test('a request added at the end is no change: the fold reads on', () => {
    const first = read([turn(1), turn(2)]);
    const next = usagePageOf([turn(1), turn(2), turn(3)], { from: first.end, checkpoint: first.checkpoint });
    expect(next.ok && next.value.events.map(event => event.offset)).toEqual([2]);
  });
  test('the last request grew, or one in the middle changed or came late: refused, so the fold counts again from the start', () => {
    const first = read([turn(1), turn(2), turn(3)]);
    for (const changed of [
      [turn(1), turn(2), turn(3, { outputTokens: 999 })],
      [turn(1), turn(2, { inputTokens: 5 }), turn(3)],
      [turn(1), turn(2), turn(2, { at: instantFromEpochMs(Date.UTC(2026, 11, 20, 9, 1, 30)) }), turn(3)],
    ])
      expect(usagePageOf(changed, { from: first.end, checkpoint: first.checkpoint })).toMatchObject({
        ok: false,
        error: { code: 'log_cursor_stale' },
      });
  });
});
