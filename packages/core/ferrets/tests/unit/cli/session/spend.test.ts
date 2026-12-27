import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import { ClientSessionApi } from '../../../../cli/lib/client.ts';
import {
  type SpendRead,
  spendCell,
  statusSpendLines,
  subtreeSpendCell,
  subtreeSpendNote,
} from '../../../../cli/lib/session/spend.ts';
import { SessionStatusController } from '../../../../cli/lib/session/status-controller.ts';
import { SessionSubtreeController } from '../../../../cli/lib/session/subtree-controller.ts';
import { renderSubtreeTable } from '../../../../cli/lib/session/subtree-table.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import type { SubtreeView } from '../../../../contract/index.ts';
import { capturedPresenter } from './controller-doubles.ts';
import { sessionView } from './session-fixtures.ts';

const fig = (usdMicros: number, unpricedCalls = 0) => ({
  usdMicros,
  calls: unpricedCalls === 0 ? 1 : 4,
  unpricedCalls,
});
const windows = (hour: number, day: number, week: number, unpriced = 0) => ({
  '1h': fig(hour, unpriced),
  '24h': fig(day, unpriced),
  '7d': fig(week, unpriced),
});

const COVERED_ALL = { sessions: 2, read: 2, pending: 0, unreadable: 0, partial: 0, notAsked: 0 };
const COVERED = { sessions: 3, read: 2, pending: 1, unreadable: 0, partial: 0, notAsked: 0 };
const READ: SpendRead = {
  windows: windows(300_000, 2_000_000, 12_000_000, 2),
  coverage: {
    ...COVERED,
    why: '1 of 3 sessions are not read yet or cannot be read; their cost is not in these totals.',
  },
  sessions: [
    { id: 'lead', status: 'read', windows: windows(200_000, 1_500_000, 9_000_000), total: fig(14_000_000) },
    { id: 'kid', status: 'read', windows: windows(100_000, 500_000, 3_000_000, 2), total: fig(1_000_000, 2) },
    { id: 'new', status: 'pending', note: 'Not read yet: queued.', windows: windows(0, 0, 0), total: null },
  ],
};

describe('a spend figure', () => {
  test('is marked as an estimate with a tilde, and as a floor with a star when calls had no price', () => {
    expect(spendCell(fig(123_400))).toBe('~$0.123');
    expect(spendCell(fig(1_200))).toBe('~$0.0012');
    expect(spendCell(fig(12_000_000))).toBe('~$12.00');
    expect(spendCell(fig(500_000, 3))).toBe('~$0.500*');
    expect(spendCell(fig(500_000, 3), undefined, true)).toBe('~$0.500* (1 of 4 calls priced)');
  });
});

describe('a partly read session in fy status', () => {
  const ZERO = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
  const partly = (own: SpendRead['sessions'][number]): SpendRead => ({
    windows: own.windows,
    coverage: {
      sessions: 1,
      read: 1,
      partial: 1,
      pending: 0,
      unreadable: 0,
      notAsked: 0,
      why: '1 of 1 sessions is only partly read.',
    },
    sessions: [own],
  });

  test('prints no figure, never ~$0, and the reason, when the read paused before its first counted call', () => {
    const read = partly({
      id: 'lead',
      status: 'partial',
      note: 'Reading paused: the next transcript record is incomplete or too large.',
      windows: { '1h': ZERO, '24h': ZERO, '7d': ZERO },
      total: ZERO,
    });
    const text = statusSpendLines(read, 'lead').join('\n');
    expect(text).not.toContain('~$0');
    expect(text).toContain('1h not counted yet');
    expect(text).toContain('run so far not counted yet');
    expect(text).toContain('Reading paused: the next transcript record is incomplete or too large.');
    expect(subtreeSpendCell(read, 'lead')).toBe('not counted yet / not counted yet');
  });

  test('marks ONLY the windows that lost calls to the cell cap as floors, and says why, though the session is read whole', () => {
    const read: SpendRead = {
      windows: windows(200_000, 1_500_000, 9_000_000),
      floor: ['7d'],
      coverage: {
        sessions: 1,
        read: 1,
        partial: 0,
        pending: 0,
        unreadable: 0,
        notAsked: 0,
        why: 'A session made more calls than the cost detail it keeps (the oldest is dropped), so its figure for the last 7d is a floor, marked *; its run so far still counts every call.',
      },
      sessions: [
        {
          id: 'lead',
          status: 'read',
          windows: windows(200_000, 1_500_000, 9_000_000),
          floor: ['7d'],
          total: fig(14_000_000),
        },
      ],
    };

    const text = statusSpendLines(read, 'lead').join('\n');

    expect(text).toContain('1h ~$0.200 · 24h ~$1.500 · 7d ~$9.000* · run so far ~$14.00');
    expect(text).toContain('its figure for the last 7d is a floor');
    expect(text).toContain('* a floor:');
  });

  test('marks what was counted so far as a floor and says it is partly read', () => {
    const read = partly({
      id: 'lead',
      status: 'partial',
      note: 'Read 40% of its transcript so far.',
      windows: windows(200_000, 1_500_000, 9_000_000),
      total: fig(14_000_000),
    });
    const text = statusSpendLines(read, 'lead').join('\n');
    expect(text).toContain('1h ~$0.200* · 24h ~$1.500* · 7d ~$9.000* · run so far ~$14.00*');
    expect(text).toContain('Read 40% of its transcript so far.');
    expect(text).toContain('* a floor:');
    expect(text).toContain('partly read');
    expect(subtreeSpendCell(read, 'lead')).toBe('~$0.200* / ~$1.500*');
  });
});

describe('the spend lines of fy status <id>', () => {
  test('say the windows and the run so far as an estimate, and the pack when it leads others', () => {
    const lines = statusSpendLines(READ, 'lead');
    expect(lines[0]).toBe(
      'spend (API-equivalent estimate at list prices, not a bill): 1h ~$0.200 · 24h ~$1.500 · 7d ~$9.000 · run so far ~$14.00',
    );
    expect(lines[1]).toBe('pack spend (it and 2 below it): 1h ~$0.300* · 24h ~$2.000* · 7d ~$12.00*');
    expect(lines).toContain(
      '* a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session lost its oldest detail',
    );
  });

  test('say why there is no number for a session not read yet, and print nothing for one it does not know', () => {
    expect(statusSpendLines(READ, 'new')).toEqual(['spend: not counted yet (Not read yet: queued.)']);
    expect(statusSpendLines(READ, 'stranger')).toEqual([]);
  });

  test('are printed after the detail block by the status controller, and left out when Usage cannot answer', async () => {
    const run = async (spend: (() => Promise<SpendRead | undefined>) | undefined, json = false) => {
      const { io, presenter } = capturedPresenter();
      const api = { get: async () => sessionView({ id: 'lead' }), ...(spend === undefined ? {} : { spend }) } as never;
      await new SessionStatusController(api, presenter).execute('lead', { json });
      return io.out.join('\n');
    };
    expect(await run(async () => READ)).toContain('spend (API-equivalent estimate');
    expect(await run(async () => undefined)).not.toContain('spend');
    expect(await run(undefined)).not.toContain('spend');
    expect(await run(async () => READ, true)).not.toContain('spend');
  });
});

const view = (): SubtreeView => ({
  root: { id: ferretId('lead'), name: 'rhett' },
  at: '2026-11-06T09:00:00.000Z' as Instant,
  endedWindowMs: 7_200_000,
  rows: [
    { id: ferretId('kid'), name: 'kid', depth: 1, state: 'running', ferretState: 'working' },
    { id: ferretId('new'), name: 'new', depth: 1, state: 'running', ferretState: 'working' },
    { id: ferretId('other'), name: 'other', depth: 1, state: 'running', ferretState: 'working' },
  ],
});

describe('the SPEND column of fy status --subtree', () => {
  test('shows the last hour and day of each helper, why one has none, and what the column is', () => {
    const lines = renderSubtreeTable(view(), Date.parse('2026-11-06T09:00:00.000Z'), READ);
    expect(lines[1]).toMatch(/^FERRET\s+MODEL\s+STATE\s+TASK\s+PR\s+SPEND 1H \/ 24H\s+LAST$/u);
    expect(lines[2]).toMatch(/^kid\s.*~\$0\.100\* \/ ~\$0\.500\*\s+-$/u);
    expect(lines[3]).toMatch(/^new\s.*not read yet\s+-$/u);
    expect(lines[4]).toMatch(/^other\s.*\s-\s+-$/u);
    expect(lines.at(-1)).toBe(subtreeSpendNote(READ));
    expect(subtreeSpendNote(READ)).toContain('API-equivalent estimate');
    expect(subtreeSpendNote(READ)).toContain('floor');
    expect(subtreeSpendCell(READ, 'kid')).toBe('~$0.100* / ~$0.500*');
  });

  test('is absent, and the table unchanged, when Usage gave no answer', () => {
    const lines = renderSubtreeTable(view(), Date.parse('2026-11-06T09:00:00.000Z'));
    expect(lines[1]).toMatch(/^FERRET\s+MODEL\s+STATE\s+TASK\s+PR\s+LAST$/u);
    expect(lines.join('\n')).not.toContain('SPEND');
  });

  test('is asked for once for the root, and never for --json', async () => {
    const asked: string[] = [];
    const api = {
      subtree: async () => view(),
      spend: async (reference: string) => (asked.push(reference), READ),
    };
    const text = capturedPresenter();
    await new SessionSubtreeController(api, text.presenter, {}).execute('lead');
    expect(asked).toEqual(['lead']);
    expect(text.io.out.join('\n')).toContain('SPEND 1H / 24H');
    const json = capturedPresenter();
    await new SessionSubtreeController(api, json.presenter, {}).execute('lead', { json: true });
    expect(asked).toEqual(['lead']);
    expect(JSON.parse(json.io.out[0] ?? '')).toEqual(view());
  });
});

describe('the client reading spend', () => {
  const clientOf = (answer: () => Promise<unknown>, seen: unknown[] = []): ClientSessionApi =>
    new ClientSessionApi({
      call: async (key: string, init?: unknown) => (seen.push({ key, init }), await answer()),
      subscribe: () => () => {},
    } as unknown as PluginClient);

  test('asks Usage under the ferret, quietly, and reads the answer', async () => {
    const seen: unknown[] = [];
    expect(await clientOf(async () => READ, seen).spend('lead')).toEqual(READ);
    expect(seen).toEqual([{ key: 'GET /v1/usage/cost', init: { query: { under: 'lead' }, quiet: true } }]);
  });

  test('gives nothing, and does not fail, when Usage is not there or answers something else', async () => {
    expect(
      await clientOf(async () => {
        throw new Error('no plugin declares the route');
      }).spend('lead'),
    ).toBeUndefined();
    expect(await clientOf(async () => ({ nope: true })).spend('lead')).toBeUndefined();
  });
});

describe('a figure that is not there is said, never printed as $0', () => {
  const none = { usdMicros: 0, calls: 5, unpricedCalls: 5 };
  const cold: SpendRead = {
    windows: windows(0, 0, 0),
    coverage: {
      sessions: 2,
      read: 0,
      pending: 2,
      unreadable: 0,
      partial: 0,
      notAsked: 0,
      why: 'Nothing could be stated yet.',
    },
    sessions: [
      { id: 'lead', status: 'pending', note: 'Not read yet: queued.', windows: windows(0, 0, 0), total: null },
      { id: 'kid', status: 'pending', windows: windows(0, 0, 0), total: null },
    ],
  };

  test('says not read yet for a pack when nothing has been read', () => {
    expect(spendCell(fig(0), cold.coverage)).toBe('not read yet');
    expect(statusSpendLines(cold, 'lead')).toEqual(['spend: not counted yet (Not read yet: queued.)']);
  });

  test('says unpriced, with how many calls, when calls ran and none had a price', () => {
    const unpriced: SpendRead = {
      windows: { '1h': none, '24h': none, '7d': none },
      coverage: { ...COVERED, read: 3, pending: 0 },
      sessions: [{ id: 'lead', status: 'read', windows: { '1h': none, '24h': none, '7d': none }, total: none }],
    };
    const lines = statusSpendLines(unpriced, 'lead').join('\n');
    expect(lines).toContain('1h no list price (5)');
    expect(lines).toContain('run so far no list price (5)');
    expect(lines).not.toContain('~$0');
    expect(lines).toContain('no list price (n): n calls ran and none had a price');
  });

  test('marks the pack as a floor, and gives the coverage sentence, while a helper is not read', () => {
    const pack = statusSpendLines({ ...READ, windows: windows(300_000, 2_000_000, 12_000_000) }, 'lead').join('\n');
    expect(pack).toContain('pack spend (it and 2 below it): 1h ~$0.300* · 24h ~$2.000* · 7d ~$12.00*');
    expect(pack).toContain('their cost is not in these totals');
  });
});

describe('a window in which nothing ran', () => {
  test('is an honest ~$0 of a read session, not a missing number', () => {
    expect(spendCell({ usdMicros: 0, calls: 0, unpricedCalls: 0 })).toBe('~$0.0000');
    expect(spendCell({ usdMicros: 0, calls: 0, unpricedCalls: 0 }, COVERED_ALL)).toBe('~$0.0000');
  });
});
