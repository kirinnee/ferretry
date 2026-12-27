/**
 * What the daemon keeps of each login's week and what it answers (`quota-history.ts`). Every name and number is invented.
 */
import { describe, expect, it } from 'bun:test';
import { burnOf, recordWeeks, type WeekRow } from '../../../daemon/lib/credentials/quota-history.ts';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const HOUR = 3_600_000;
const empty = { format: 1 as const, logins: {} };
const week = (id: string, used: number | undefined, extra: Partial<WeekRow> = {}): WeekRow => ({
  id,
  harness: 'claude-code',
  planType: 'ultra',
  ...(used === undefined ? {} : { usedPercent: used }),
  ...extra,
});

describe('recordWeeks', () => {
  it('keeps a reading when it is the first, with its own time and reset time', () => {
    const next = recordWeeks(
      empty,
      [week('a', 10, { at: new Date(NOW - HOUR).toISOString(), resetsAt: new Date(NOW + HOUR).toISOString() })],
      NOW,
    );
    expect(next?.logins.a).toEqual([[NOW - HOUR, 10, NOW + HOUR]]);
  });
  it('writes nothing when no week changed, and nothing for a login that has no reading', () => {
    const once = recordWeeks(empty, [week('a', 10)], NOW);
    expect(once).toBeDefined();
    expect(recordWeeks(once ?? empty, [week('a', 10)], NOW + HOUR)).toBeUndefined();
    expect(recordWeeks(empty, [week('a', undefined)], NOW)).toBeUndefined();
  });
  it('appends a change, never going back in time', () => {
    const once = recordWeeks(empty, [week('a', 10)], NOW);
    const twice = recordWeeks(
      once ?? empty,
      [week('a', 14, { at: new Date(NOW - 5 * HOUR).toISOString() })],
      NOW + HOUR,
    );
    expect(twice?.logins.a).toEqual([
      [NOW, 10, 0],
      [NOW, 14, 0],
    ]);
  });
  it('forgets readings older than 60 days, and a login that is gone', () => {
    const old = {
      format: 1 as const,
      logins: {
        a: [[NOW - 61 * 24 * HOUR, 5, 0]] as [number, number, number][],
        gone: [[NOW, 1, 0]] as [number, number, number][],
      },
    };
    const next = recordWeeks(old, [week('a', 7)], NOW);
    expect(next?.logins).toEqual({ a: [[NOW, 7, 0]] });
  });
  it('keeps at most 6000 readings of a login', () => {
    const many = {
      format: 1 as const,
      logins: { a: Array.from({ length: 6000 }, (_, i) => [NOW - 6000 + i, i % 100, 0] as [number, number, number]) },
    };
    expect(recordWeeks(many, [week('a', 100)], NOW)?.logins.a).toHaveLength(6000);
  });
});

describe('burnOf', () => {
  const history = {
    format: 1 as const,
    logins: {
      u: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 30, 0],
      ] as [number, number, number][],
      m: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 30, 0],
      ] as [number, number, number][],
      x: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 90, 0],
      ] as [number, number, number][],
      c: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 20, 0],
      ] as [number, number, number][],
    },
  };
  const rows: WeekRow[] = [
    week('u', 30),
    week('m', 30, { planType: 'max' }),
    week('x', 90, { planType: undefined }),
    { id: 'c', harness: 'codex', usedPercent: 20 },
    { id: 'z', harness: 'something-else', usedPercent: 1 },
  ];
  const burn = burnOf(history, rows, NOW);
  it('weighs Claude climbs to one Ultra week: Ultra x1, Max x0.5; an unknown plan is named and adds nothing', () => {
    const claude = burn.makers.find(maker => maker.kind === 'claude');
    expect(claude?.rises).toEqual([
      { at: NOW - 2 * HOUR, points: 20 },
      { at: NOW - 2 * HOUR, points: 10 },
    ]);
    expect(claude?.unknownSize).toEqual(['x']);
    expect(claude?.held).toBe(1.5);
  });
  it('counts a Codex week as one week of its own, with no plan table; other makers are not here', () => {
    const codex = burn.makers.find(maker => maker.kind === 'codex');
    expect(codex?.rises).toEqual([{ at: NOW - 2 * HOUR, points: 10 }]);
    expect(codex?.held).toBe(1);
    expect(burn.makers).toHaveLength(2);
  });
  it('a maker with no login is not in the answer', () => {
    expect(
      burnOf(history, [{ id: 'c', harness: 'codex', usedPercent: 20 }], NOW).makers.map(maker => maker.kind),
    ).toEqual(['codex']);
  });
});
