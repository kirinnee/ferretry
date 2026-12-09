import { describe, expect, test } from 'bun:test';
import { lastWords, listRow, listView, money } from '../../../app/lib/vm-list.ts';
import { listAnswer, loopRow, summary } from '../../support/app-fixtures.ts';

const NOW = Date.parse('2026-12-09T15:00:00.000Z');
const PT = 'America/Los_Angeles';

describe('a list row', () => {
  test('title, state chip, next time in PST, today’s numbers and the last outcome', () => {
    expect(listRow(loopRow(), summary(), NOW, PT)).toEqual({
      id: 'L1',
      title: 'Review rounds',
      chip: { label: 'On', tone: 'ok' },
      next: 'Next 9:00 AM',
      today: 'Today 3 of 8 runs · $1.20',
      last: 'Changed something',
    });
  });

  test('spend unknown is said, not shown as $0.00', () => {
    expect(listRow(loopRow(), summary({ usdToday: null }), NOW, PT).today).toBe('Today 3 of 8 runs · spend unknown');
    expect(money(null)).toBe('spend unknown');
    expect(money(0)).toBe('$0.00');
  });

  test('a paused, halted, done or off loop shows no next time and its own chip', () => {
    const states = { paused: 'warn', halted: 'err', done: 'pend', off: 'pend' } as const;
    for (const [state, tone] of Object.entries(states)) {
      const row = listRow(loopRow({ state }), summary(), NOW, PT);
      expect(row.next).toBeNull();
      expect(row.chip.tone).toBe(tone);
    }
  });

  test('an on loop with nothing scheduled shows no next time', () => {
    expect(listRow(loopRow({ nextAt: null }), summary(), NOW, PT).next).toBeNull();
  });

  test('no summary is "No numbers yet"', () => {
    const row = listRow(loopRow(), undefined, NOW, PT);
    expect(row.today).toBe('No numbers yet');
    expect(row.last).toBe('No runs yet');
  });
});

describe('how the last run ended', () => {
  const last = (over: Record<string, unknown>) =>
    summary({ last: { state: 'failed', outcome: null, reasonClass: null, endedAt: null, ...over } }).last;
  test('an outcome, a reason, still going, or waiting', () => {
    expect(lastWords(null)).toBe('No runs yet');
    expect(lastWords(last({ outcome: 'blocked' }))).toBe('Blocked');
    expect(lastWords(last({ reasonClass: 'timeout' }))).toBe('Last run ran out of time');
    expect(lastWords(last({ state: 'running' }))).toBe('Running now');
    expect(lastWords(last({ state: 'starting' }))).toBe('Running now');
    expect(lastWords(last({ state: 'queued' }))).toBe('Waiting to start');
  });
});

describe('the list as a screen', () => {
  test('rows, no brake, and the cursor', () => {
    const view = listView(listAnswer({ nextCursor: '1' }), NOW, PT);
    expect(view.rows).toHaveLength(1);
    expect(view.halted).toBeNull();
    expect(view.empty).toBe(false);
    expect(view.nextCursor).toBe('1');
  });

  test('an empty list says so', () => {
    expect(listView(listAnswer({ rows: [], summaries: {} }), NOW, PT).empty).toBe(true);
  });

  test('the brake is a sentence with its time in the viewer’s zone', () => {
    const view = listView(listAnswer({ halted: { at: Date.parse('2026-12-09T14:00:00.000Z'), by: 'owner' } }), NOW, PT);
    expect(view.halted).toBe('Every loop is halted since 6:00 AM. Nothing new starts.');
  });
});
