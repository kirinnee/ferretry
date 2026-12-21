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

const fig = (usdMicros: number, unpricedCalls = 0) => ({ usdMicros, unpricedCalls });
const windows = (hour: number, day: number, week: number, unpriced = 0) => ({
  '1h': fig(hour, unpriced),
  '24h': fig(day, unpriced),
  '7d': fig(week, unpriced),
});

const READ: SpendRead = {
  windows: windows(300_000, 2_000_000, 12_000_000, 2),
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
  });
});

describe('the spend lines of fy status <id>', () => {
  test('say the windows and the run so far as an estimate, and the pack when it leads others', () => {
    const lines = statusSpendLines(READ, 'lead');
    expect(lines[0]).toBe(
      'spend (API-equivalent estimate at list prices, not a bill): 1h ~$0.200 · 24h ~$1.500 · 7d ~$9.000 · run so far ~$14.00',
    );
    expect(lines[1]).toBe('pack spend (it and 2 below it): 1h ~$0.300* · 24h ~$2.000* · 7d ~$12.00*');
    expect(lines).toContain('* some calls had no price, so that figure is a floor');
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
