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
      total: { usdMicros: 14_000_000, calls: 9, unpricedCalls: 0 },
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
  coverage: {
    sessions: 2,
    read: 1,
    pending: 1,
    unreadable: 0,
    omitted: 0,
    partial: 0,
    notAsked: 0,
    why: '1 of 2 sessions are not read yet.',
  },
};

describe('a partly read session', () => {
  const partlyRead = (calls: number, micros: number): LiveCost => ({
    ...COST,
    leads: [],
    logins: [],
    models: [],
    windows: { '1h': win(micros, calls), '24h': win(micros, calls), '7d': win(micros, calls) },
    sessions: [
      {
        ...COST.sessions[0]!,
        status: 'partial',
        note: 'Reading paused: the next transcript record is incomplete or too large.',
        windows: { '1h': win(micros, calls), '24h': win(micros, calls), '7d': win(micros, calls) },
        total: win(micros, calls),
      },
    ],
    coverage: {
      sessions: 1,
      read: 1,
      partial: 1,
      pending: 0,
      unreadable: 0,
      omitted: 0,
      notAsked: 0,
      why: '1 of 1 sessions is partly read.',
    },
  });

  test('prints no figure, never ~$0, when the read paused before its first counted call', () => {
    const text = renderLiveCost(partlyRead(0, 0)).join('\n');
    expect(text).not.toContain('~$0');
    expect(text).toContain('not counted yet');
    expect(text).toContain('Reading paused');
    expect(liveCostSummary(partlyRead(0, 0))).toContain('not counted yet');
  });

  test('marks a priced prefix as a floor and says what the star means', () => {
    const text = renderLiveCost(partlyRead(3, 500_000)).join('\n');
    expect(text).toContain('~$0.500*');
    expect(text).toContain('partly read');
  });
});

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
    expect(text).toContain('* a floor: some calls had no price');
  });

  test('says how many quieter sessions are not listed, and that the totals count them', () => {
    const lines = renderLiveCost({ ...COST, coverage: { ...COST.coverage, omitted: 3 } });
    expect(lines).toContain('3 quieter sessions are not listed; every total above counts them.');
  });

  test('is one summary line for fy usage', () => {
    expect(liveCostSummary({ ...COST, coverage: { ...COST.coverage, read: 2, pending: 0 } })).toBe(
      'Live sessions (API-equivalent estimate): 1h ~$0.123 · 24h ~$2.000 · 7d ~$12.00 — `fy usage spend` for the breakdown',
    );
  });
});

describe('a number that is not there is never printed as zero', () => {
  const empty = windows(0, 0, 0);
  const cold: LiveCost = {
    ...COST,
    windows: { '1h': win(0, 0), '24h': win(0, 0), '7d': win(0, 0) },
    sessions: [],
    leads: [],
    logins: [],
    models: [],
    coverage: {
      sessions: 3,
      read: 0,
      pending: 3,
      unreadable: 0,
      omitted: 0,
      partial: 0,
      notAsked: 0,
      why: 'Nothing could be stated yet: none of the 3 sessions has been read.',
    },
  };

  test('says nothing has been read yet, with the reason, instead of three zero-dollar estimates', () => {
    // Act
    const text = renderLiveCost(cold).join('\n');

    // Assert
    expect(text).toContain('not read yet');
    expect(text).not.toContain('$0');
    expect(text).toContain('Nothing could be stated yet');
    expect(liveCostSummary(cold)).toContain('1h not read yet');
    expect(liveCostSummary(cold)).not.toContain('$');
  });

  test('says unpriced, and how many calls, when calls ran and none could be priced', () => {
    // Arrange
    const none = { '1h': win(0, 3, 3), '24h': win(0, 5, 5), '7d': win(0, 9, 9) };

    // Act
    const text = renderLiveCost({ ...COST, windows: none, leads: [row('wren', none)], models: [], logins: [] }).join(
      '\n',
    );

    // Assert
    expect(text).toContain('no list price (3)');
    expect(text).toContain('no list price (9)');
    expect(text).toContain('none had a price in the catalog, so there is no figure; it is not $0');
  });

  test('keeps a marked floor where only some calls were priced, and for a total with a session missing', () => {
    expect(costCell(win(500_000, 4, 1))).toBe('~$0.500*');
    expect(costCell(win(500_000, 4), { ...COST.coverage, pending: 1 })).toBe('~$0.500*');
    expect(costCell(empty['1h'], { ...COST.coverage, pending: 1 })).toBe('~$0.0000*');
    expect(renderLiveCost(COST).join('\n')).toContain('some sessions are not counted yet');
  });
});
