import { describe, expect, test } from 'bun:test';
import type { CostRow, CostWindows, LiveCost } from '../../../contract/index.ts';
import { costCell, liveCostSummary, renderLiveCost } from '../../../cli/lib/cost-render.ts';

const win = (micros: number, calls = 1, unpriced = 0) => ({ usdMicros: micros, calls, unpricedCalls: unpriced });
const windows = (hour: number, day: number, week: number, unpriced = 0): CostWindows => ({
  '1h': win(hour, 1, unpriced),
  '24h': win(day, 2, unpriced),
  '7d': win(week, 3, unpriced),
});
const row = (id: string, w: CostWindows, sessions = 1): CostRow => ({ id, label: `${id}!`, sessions, windows: w });

const COST: LiveCost = {
  v: 1,
  computedAt: '2026-12-21T10:00:00.000Z',
  estimate: true,
  note: 'An API-equivalent estimate: x.',
  windows: windows(123_400, 2_000_000, 12_000_000),
  sessions: [
    {
      id: 'wren' as never,
      name: 'wren',
      lead: 'wren' as never,
      login: 'claude-a',
      state: 'working',
      status: 'read',
      windows: windows(123_400, 2_000_000, 12_000_000),
      total: { usdMicros: 14_000_000, unpricedCalls: 0 },
    },
    {
      id: 'finch' as never,
      name: 'finch',
      lead: 'wren' as never,
      login: null,
      state: 'working',
      status: 'pending',
      note: 'Not read yet: queued.',
      windows: windows(0, 0, 0),
      total: null,
    },
  ],
  leads: [row('wren', windows(123_400, 2_000_000, 12_000_000), 2)],
  logins: [row('claude-a', windows(123_400, 2_000_000, 12_000_000))],
  models: [row('gpt-6.2-sol', windows(100, 200, 300, 4))],
  coverage: { sessions: 2, read: 1, pending: 1, unreadable: 0, omitted: 0, why: '1 of 2 sessions are not read yet.' },
};

describe('a cost cell', () => {
  test('is marked as an estimate, and a floor when some calls had no price', () => {
    expect(costCell(win(123_400))).toBe('~$0.123');
    expect(costCell(win(0, 0))).toBe('~$0.0000');
    expect(costCell(win(500_000, 4, 2))).toBe('~$0.500*');
  });
});

describe('the live cost table', () => {
  const text = renderLiveCost(COST).join('\n');

  test('says it is an API-equivalent estimate before any number', () => {
    expect(text.indexOf('API-equivalent estimate')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('API-equivalent estimate')).toBeLessThan(text.indexOf('~$'));
  });

  test('shows the three windows for the whole, each lead, login and model', () => {
    expect(text).toContain('1h');
    expect(text).toContain('24h');
    expect(text).toContain('7d');
    for (const part of ['wren!', 'claude-a!', 'gpt-6.2-sol!', '~$0.123', '~$2.000', '~$12.00'])
      expect(text).toContain(part);
  });

  test('names a session that has no number and why, and explains the star', () => {
    expect(text).toContain('finch');
    expect(text).toContain('Not read yet: queued.');
    expect(text).toContain('1 of 2 sessions are not read yet.');
    expect(text).toContain('* some calls had no price');
  });

  test('says how many quieter sessions are not listed, and that the totals count them', () => {
    const lines = renderLiveCost({ ...COST, coverage: { ...COST.coverage, omitted: 3 } });
    expect(lines).toContain('3 quieter sessions are not listed; every total above counts them.');
  });

  test('is one summary line for fy usage', () => {
    expect(liveCostSummary(COST)).toBe(
      'Live sessions (API-equivalent estimate): 1h ~$0.123 · 24h ~$2.000 · 7d ~$12.00 — `fy usage spend` for the breakdown',
    );
  });
});
