/**
 * What the daemon keeps of each login's week and what it answers (`quota-history.ts`). Every name and number is invented.
 */
import { describe, expect, it } from 'bun:test';
import { type QuotaHistoryState, QuotaHistoryStateSchema } from '../../../contract/index.ts';
import { burnOf, recordWeeks, type WeekRow } from '../../../daemon/lib/credentials/quota-history.ts';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const empty = { format: 1 as const, logins: {} };
const week = (id: string, used: number | undefined, extra: Partial<WeekRow> = {}): WeekRow => ({
  id,
  ...(used === undefined ? {} : { usedPercent: used }),
  ...extra,
});
type Rows = [number, number, number][];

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
    expect(twice).toBeUndefined();
    const later = recordWeeks(once ?? empty, [week('a', 14)], NOW + HOUR);
    expect(later?.logins.a).toEqual([
      [NOW, 10, 0],
      [NOW + HOUR, 14, 0],
    ]);
  });
  it('a change within 15 minutes of the last reading waits for the next look: no two readings are closer', () => {
    const once = recordWeeks(empty, [week('a', 10)], NOW) ?? empty;
    expect(recordWeeks(once, [week('a', 11)], NOW + 5 * MINUTE)).toBeUndefined();
    expect(recordWeeks(once, [week('a', 11)], NOW + 15 * MINUTE)?.logins.a).toHaveLength(2);
  });
  it('a reset time that moves by 30 seconds is the same one and adds no row; one that moves by 2 minutes is a new one', () => {
    const reset = NOW + 3 * DAY;
    const once = recordWeeks(empty, [week('a', 10, { resetsAt: new Date(reset).toISOString() })], NOW) ?? empty;
    const later = NOW + HOUR;
    expect(
      recordWeeks(once, [week('a', 10, { resetsAt: new Date(reset + 30_000).toISOString() })], later),
    ).toBeUndefined();
    expect(
      recordWeeks(once, [week('a', 10, { resetsAt: new Date(reset + 2 * MINUTE).toISOString() })], later)?.logins.a,
    ).toHaveLength(2);
    // A reset time that appears or goes is a change too.
    expect(recordWeeks(once, [week('a', 10)], later)?.logins.a).toHaveLength(2);
  });
  it('forgets readings older than 16 days but the newest of them, and a login that is gone', () => {
    const old = {
      format: 1 as const,
      logins: {
        a: [
          [NOW - 20 * DAY, 3, 0],
          [NOW - 17 * DAY, 5, 0],
        ] as Rows,
        gone: [[NOW, 1, 0]] as Rows,
      },
    };
    const next = recordWeeks(old, [week('a', 7)], NOW);
    expect(next?.logins).toEqual({
      a: [
        [NOW - 17 * DAY, 5, 0],
        [NOW, 7, 0],
      ],
    });
  });
  it('a login that stood still for 20 days keeps its one old reading: nothing is written and its first time stays', () => {
    const quiet = { format: 1 as const, logins: { a: [[NOW - 20 * DAY, 100, 0]] as Rows } };
    expect(recordWeeks(quiet, [week('a', 100)], NOW)).toBeUndefined();
    const still = recordWeeks(quiet, [week('a', 100), week('b', 5)], NOW);
    expect(still?.logins.a).toEqual([[NOW - 20 * DAY, 100, 0]]);
  });
  it('a reading 17 days before and one 2 days before: both are there, so the 20 points between them are counted', () => {
    const rows = { format: 1 as const, logins: { a: [[NOW - 17 * DAY, 40, 0]] as Rows } };
    const next = recordWeeks(
      rows,
      [week('a', 60, { at: new Date(NOW - 2 * DAY).toISOString() })],
      NOW - 2 * DAY + 20 * MINUTE,
    );
    expect(next?.logins.a).toEqual([
      [NOW - 17 * DAY, 40, 0],
      [NOW - 2 * DAY, 60, 0],
    ]);
  });
  it('keeps at most 2000 readings of a login', () => {
    const many = {
      format: 1 as const,
      logins: { a: Array.from({ length: 2000 }, (_, i) => [NOW - 2000 * MINUTE + i * MINUTE, i % 100, 0]) as Rows },
    };
    const next = recordWeeks(many, [week('a', 100)], NOW + HOUR);
    expect(next?.logins.a).toHaveLength(2000);
    expect(next?.logins.a?.at(-1)?.[1]).toBe(100);
  });
  it('twenty logins at their most, 16 days of a change at every 15-minute look (the fastest a reading is kept), stay under a state document’s 4 MB and under the schema', () => {
    let history: QuotaHistoryState = empty;
    const ids = Array.from({ length: 20 }, (_, i) => `login-${String(i)}`);
    const start = NOW - 16 * DAY;
    for (let at = start; at <= NOW; at += 15 * MINUTE) {
      const rows = ids.map(id =>
        week(id, Math.round(((at - start) / (15 * MINUTE)) % 90), { at: new Date(at).toISOString() }),
      );
      history = recordWeeks(history, rows, at) ?? history;
    }
    expect(QuotaHistoryStateSchema.safeParse(history).success).toBe(true);
    // As the file is written (indented), the bytes are what the 4 MB limit counts.
    expect(JSON.stringify(history, null, 2).length).toBeLessThan(4_000_000);
    expect(Math.max(...ids.map(id => history.logins[id]?.length ?? 0))).toBeGreaterThan(1000);
  });
});

describe('burnOf', () => {
  const history = {
    format: 1 as const,
    logins: {
      u: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 30, 0],
      ] as Rows,
      m: [
        [NOW - 5 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 30, 0],
      ] as Rows,
      x: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 90, 0],
      ] as Rows,
      c: [
        [NOW - 3 * HOUR, 10, 0],
        [NOW - 2 * HOUR, 20, 0],
      ] as Rows,
    },
  };
  const rows = [
    { id: 'u', name: 'Ultra login', kindId: 'claude', size: 10 },
    { id: 'm', name: 'Max login', kindId: 'claude', size: 5 },
    { id: 'x', name: 'Odd login', kindId: 'claude', size: undefined },
    { id: 'c', name: 'ChatGPT login', kindId: 'chatgpt', size: 10 },
  ];
  const burn = burnOf(history, rows, NOW);
  it('weighs climbs to one Ultra week: Ultra x1, Max x0.5; an unknown plan is named by its page name and adds nothing', () => {
    const claude = burn.makers.find(maker => maker.kind === 'claude');
    expect(claude?.rises).toEqual([
      { at: NOW - 2 * HOUR, points: 20 },
      { at: NOW - 2 * HOUR, points: 10 },
    ]);
    expect(claude?.unknownSize).toEqual(['Odd login']);
    expect(claude?.sized).toEqual(['Ultra login', 'Max login']);
    // The odd login read 10 then 90: its climb stands by itself, in points of ITS OWN week, never weighed, never dropped.
    expect(claude?.apart).toEqual([{ at: NOW - 2 * HOUR, points: 80 }]);
  });
  it('"you have" holds only the logins that were handed in as counting: 1 Ultra + 0.5 Max, the unknown one adds none', () => {
    expect(burn.makers.find(maker => maker.kind === 'claude')?.held).toBe(1.5);
    expect(burn.makers.find(maker => maker.kind === 'chatgpt')?.held).toBe(1);
  });
  it('says since when the maker is read: the EARLIEST first reading of its logins', () => {
    expect(burn.makers.find(maker => maker.kind === 'claude')?.since).toBe(NOW - 5 * HOUR);
    expect(burn.makers.find(maker => maker.kind === 'chatgpt')?.since).toBe(NOW - 3 * HOUR);
  });
  it('a login added today beside one of 10 days leaves since at 10 days; one with no reading yet leaves it to the others; a maker with none has no since', () => {
    const beside = {
      format: 1 as const,
      logins: { old: [[NOW - 10 * DAY, 5, 0]] as Rows, fresh: [[NOW - HOUR, 2, 0]] as Rows },
    };
    const two = [
      { id: 'old', name: 'Old', kindId: 'claude', size: 10 },
      { id: 'fresh', name: 'Fresh', kindId: 'claude', size: 10 },
    ];
    expect(burnOf(beside, two, NOW).makers[0]?.since).toBe(NOW - 10 * DAY);
    const some = burnOf(history, [...rows, { id: 'new', name: 'New', kindId: 'claude', size: 10 }], NOW);
    expect(some.makers.find(maker => maker.kind === 'claude')?.since).toBe(NOW - 5 * HOUR);
    expect(burnOf(empty, [rows[3] as (typeof rows)[number]], NOW).makers[0]?.since).toBeUndefined();
  });
  it('a block with no login is not in the answer', () => {
    expect(burnOf(history, [rows[3] as (typeof rows)[number]], NOW).makers.map(maker => maker.kind)).toEqual([
      'chatgpt',
    ]);
  });
});
