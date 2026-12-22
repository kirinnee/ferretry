import { describe, it } from 'bun:test';
import should from 'should';
import {
  dailyLine,
  dailyLineRef,
  dayStartMs,
  localDay,
  previousDay,
  shortSpan,
  weeklyReadings,
} from '../../daemon/lib/daily-line.ts';
import { OUTAGES_KEPT } from '../../daemon/lib/outage.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';

/** Pacific, December: UTC-8. 2026-12-19 00:00 PST = 08:00Z. */
const START = Date.parse('2026-12-19T08:00:00.000Z');
const END = Date.parse('2026-12-20T08:00:00.000Z');
const NOW = Date.parse('2026-12-20T09:00:00.000Z');

const action = (kind: WardenAction['action'], at: string, extra: Partial<WardenAction> = {}): WardenAction =>
  ({ at, sessionId: 's1', action: kind, outcome: 'done', by: 'warden', detail: 'x', ...extra }) as WardenAction;

describe('the owner’s local day', () => {
  it('should be the Pacific day, not the UTC one', () => {
    should(localDay(Date.parse('2026-12-20T07:59:59.000Z'))).equal('2026-12-19');
    should(localDay(Date.parse('2026-12-20T08:00:00.000Z'))).equal('2026-12-20');
  });

  it('should find the first instant of the day, and the day before it', () => {
    should(dayStartMs(NOW)).equal(END);
    should(previousDay(NOW)).eql({ day: '2026-12-19', start: START, end: END });
  });

  it('should hold on a day that is 23 or 25 hours long', () => {
    const springForward = Date.parse('2026-03-08T20:00:00.000Z');
    const before = previousDay(springForward);
    should(before.end - before.start).equal(24 * 3_600_000);
    const afterShort = previousDay(Date.parse('2026-03-09T20:00:00.000Z'));
    should(afterShort.end - afterShort.start).equal(23 * 3_600_000);
    const afterLong = previousDay(Date.parse('2026-11-02T20:00:00.000Z'));
    should(afterLong.end - afterLong.start).equal(25 * 3_600_000);
  });
});

describe('a span, said short', () => {
  it('should say seconds, minutes, and hours with their minutes', () => {
    should(shortSpan(0)).equal('1 s');
    should(shortSpan(45_000)).equal('45 s');
    should(shortSpan(12 * 60_000)).equal('12 min');
    should(shortSpan(3 * 3_600_000)).equal('3 h');
    should(shortSpan(3 * 3_600_000 + 5 * 60_000)).equal('3 h 5 min');
  });
});

describe('the daily line', () => {
  const day = { day: '2026-12-19', start: START, end: END, nowMs: NOW };

  it('should say what Warden did that day, counted by kind, and how long the internet was down', () => {
    const line = dailyLine({
      ...day,
      actions: [
        action('nudge', '2026-12-19T10:00:00.000Z'),
        action('nudge', '2026-12-19T11:00:00.000Z'),
        action('restart', '2026-12-19T12:00:00.000Z'),
      ],
      outages: [{ since: START + 3_600_000, until: START + 3_600_000 + 720_000 }],
    });
    should(line?.subject).equal('Dec 19: Warden nudged 2, restarted 1. The internet was down for 12 min.');
    should(line?.notice).be.true();
    should(line?.ping).be.undefined();
  });

  it('should say only the outage when Warden did nothing, and only the acts when the internet stayed up', () => {
    should(dailyLine({ ...day, actions: [], outages: [{ since: START, until: START + 60_000 }] })?.why).equal(
      'The internet was down for 1 min.',
    );
    should(dailyLine({ ...day, actions: [action('stop', '2026-12-19T10:00:00.000Z')], outages: [] })?.why).equal(
      'Warden stopped 1.',
    );
  });

  it('should say NOTHING for a day with nothing in it', () => {
    should(dailyLine({ ...day, actions: [], outages: [] })).be.undefined();
  });

  it('should not count what is not a Warden act that day: another day, a failed or held act, the owner’s own, a verdict, an unreadable time', () => {
    const line = dailyLine({
      ...day,
      actions: [
        action('nudge', '2026-12-18T10:00:00.000Z'),
        action('nudge', '2026-12-20T09:00:00.000Z'),
        action('nudge', '2026-12-19T10:00:00.000Z', { outcome: 'failed' }),
        action('nudge', '2026-12-19T10:00:00.000Z', { outcome: 'held' }),
        action('nudge', '2026-12-19T10:00:00.000Z', { actor: 'owner' }),
        action('bless', '2026-12-19T10:00:00.000Z'),
        action('approve_command', '2026-12-19T10:00:00.000Z'),
        action('nudge', 'not a time'),
      ],
      outages: [],
    });
    should(line).be.undefined();
  });

  it('should count an outage only for the part inside the day', () => {
    const line = dailyLine({
      ...day,
      actions: [],
      outages: [{ since: END - 600_000, until: END + 3_600_000 }],
    });
    should(line?.why).equal('The internet was down for 10 min.');
  });

  it('should say "at least" when the ledger was full and began after the day did: an older outage of that day may be gone', () => {
    const outages = Array.from({ length: OUTAGES_KEPT }, (_, index) => ({
      since: START + (index + 1) * 3_600_000,
      until: START + (index + 1) * 3_600_000 + 60_000,
    }));
    const line = dailyLine({ ...day, actions: [], outages });
    should(line?.why).match(/^The internet was down for at least /u);
  });

  it('should say "under 1 s", never "at least 1 s", when the floor is under a second: a full ledger with 500 ms of yesterday in it', () => {
    // 20 entries: one outage that starts 500 ms before the day ends, 19 that start the next day. The ledger is full and its oldest
    // entry begins after the day did, so what is known of the day is a floor, and the floor is 500 ms.
    const outages = [
      { since: END - 500, until: END + 4000 },
      ...Array.from({ length: OUTAGES_KEPT - 1 }, (_, index) => ({
        since: END + (index + 1) * 3_600_000,
        until: END + (index + 1) * 3_600_000 + 1000,
      })),
    ];
    const line = dailyLine({ ...day, actions: [], outages, nowMs: END + 48 * 3_600_000 });
    should(line?.why).equal('The internet was down for under 1 s that Warden can still count.');
    should(line?.why).not.match(/at least 1 s/u);
    // The same, with the ledger's oldest entry beginning after the day did: the 500 ms inside the day is all that is known.
    const late = [
      { since: START + 3_600_000, until: START + 3_600_000 + 500 },
      ...Array.from({ length: OUTAGES_KEPT - 1 }, (_, index) => ({
        since: END + (index + 1) * 3_600_000,
        until: END + (index + 1) * 3_600_000 + 1000,
      })),
    ];
    const said = dailyLine({ ...day, actions: [], outages: late, nowMs: END + 48 * 3_600_000 });
    should(said?.why).equal('The internet was down for under 1 s that Warden can still count.');
    should(said?.why).not.match(/at least 1 s/u);
  });

  it('should floor a span under a second to "under 1 s" and a longer one to whole seconds', () => {
    should(shortSpan(500, true)).equal('under 1 s');
    should(shortSpan(0, true)).equal('under 1 s');
    should(shortSpan(999, true)).equal('under 1 s');
    should(shortSpan(1000, true)).equal('1 s');
    should(shortSpan(1999, true)).equal('1 s');
    should(shortSpan(500)).equal('1 s');
  });

  it('should floor, never round up, a span that is only a floor: 10 min 40 s is "at least 10 min"', () => {
    const outages = Array.from({ length: OUTAGES_KEPT }, (_, index) => ({
      since: START + (index + 1) * 3_600_000,
      until: index === 0 ? START + 3_600_000 + 640_000 : START + (index + 1) * 3_600_000,
    }));
    const line = dailyLine({ ...day, actions: [], outages });
    should(line?.why).equal('The internet was down for at least 10 min.');
    should(shortSpan(640_000)).equal('11 min');
    should(shortSpan(640_000, true)).equal('10 min');
    should(shortSpan(30_900, true)).equal('30 s');
  });

  it('should say the plain span when the ledger still reaches back before the day began', () => {
    const outages = Array.from({ length: OUTAGES_KEPT }, (_, index) => ({
      since: START - 3_600_000 + index * 60_000,
      until: START - 3_600_000 + index * 60_000 + 30_000,
    }));
    outages.push({ since: START + 3_600_000, until: START + 3_600_000 + 60_000 });
    const line = dailyLine({ ...day, actions: [], outages });
    should(line?.why).equal('The internet was down for 1 min.');
  });

  it('should name each day by its own key', () => {
    should(dailyLineRef('2026-12-19')).equal('warden:daily-line:2026-12-19');
  });
});

describe('the logins above 80 % of the week (limits, case 7)', () => {
  const day = { day: '2026-12-19', start: START, end: END, nowMs: NOW, actions: [], outages: [] };
  const read = (login: string, usedPercent: number | undefined, ageMs = 15 * 60_000) => ({
    login,
    usedPercent,
    readAtMs: NOW - ageMs,
  });

  it('should name a login above 80 % with a fresh reading, the fullest first, and make a line from that alone', () => {
    const line = dailyLine({ ...day, weekly: [read('claude-2', 86.9), read('codex-1', 91), read('claude-3', 40)] });
    should(line?.why).equal('Above 80 % of the week used: codex-1 91 %, claude-2 86.9 %.');
  });

  it('should say a share just above 80 as it is, not as 80', () => {
    const line = dailyLine({ ...day, weekly: [read('a', 80.4), read('b', 86.97), read('c', 91)] });
    should(line?.why).equal('Above 80 % of the week used: c 91 %, b 86.9 %, a 80.4 %.');
    should(dailyLine({ ...day, weekly: [read('d', 80.05)] })?.why).equal(
      'Above 80 % of the week used: d just over 80 %.',
    );
  });

  it('should not name a login whose week has already reset, however high the old reading was', () => {
    const weekly = [
      { login: 'a', usedPercent: 94, readAtMs: NOW - 60_000, resetsAtMs: NOW - 1 },
      { login: 'b', usedPercent: 94, readAtMs: NOW - 60_000, resetsAtMs: NOW },
      { login: 'c', usedPercent: 94, readAtMs: NOW - 60_000, resetsAtMs: NOW + 1 },
    ];
    should(dailyLine({ ...day, weekly })?.why).equal('Above 80 % of the week used: c 94 %.');
  });

  it('should say nothing for exactly 80 %, an unknown number, a missing, old or future reading', () => {
    const weekly = [
      read('a', 80),
      read('b', undefined),
      { login: 'c', usedPercent: 95, readAtMs: undefined },
      read('d', 95, 2 * 3_600_000 + 1),
      read('e', 95, -1),
      { login: 'f', usedPercent: Number.NaN, readAtMs: NOW },
      { login: 'g', usedPercent: 95, readAtMs: Number.NaN },
    ];
    should(dailyLine({ ...day, weekly })).be.undefined();
  });

  it('should still say a reading of exactly two hours old, name a login once, and add to the other sentences', () => {
    const line = dailyLine({
      ...day,
      weekly: [read('a', 90, 2 * 3_600_000), read('a', 95)],
      actions: [action('nudge', '2026-12-19T10:00:00.000Z')],
    });
    should(line?.why).equal('Warden nudged 1. Above 80 % of the week used: a 95 %.');
  });

  it('should read the weekly share and its stamp from a login row, the weekly window first, then the provider stamp', () => {
    const at = new Date(NOW - 60_000).toISOString();
    should(
      weeklyReadings([
        {
          id: 'x',
          status: { word: 'ready' },
          usage: { at, fiveHour: {}, weekly: { usedPercent: 91, resetsAt: new Date(NOW + 60_000).toISOString() } },
        },
        { id: 'y', status: {}, usage: { fiveHour: {}, weekly: { usedPercent: 50 }, provider: { at } } },
        { id: 'z', status: {}, usage: { at: 'nonsense', fiveHour: {}, weekly: {} } },
      ] as never),
    ).eql([
      { login: 'x', usedPercent: 91, readAtMs: NOW - 60_000, resetsAtMs: NOW + 60_000 },
      { login: 'y', usedPercent: 50, readAtMs: NOW - 60_000 },
      { login: 'z', usedPercent: undefined, readAtMs: undefined },
    ]);
  });
});
