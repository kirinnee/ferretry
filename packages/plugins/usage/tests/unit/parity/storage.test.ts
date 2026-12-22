/** Parity rows F-0130, F-0230, F-0231, F-0253, F-0254, F-0255 (docs/design/rebuild-parity.md, usage). */
import { describe, expect, test } from 'bun:test';
import type { CompactionHistorySource } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import {
  BudgetReached,
  COMPACTION_HISTORY_STATE,
  CompactionHistoryFileSchema,
  PAUSE_TOLD_STATE,
  PAUSES_STATE,
  INSIGHTS_STATE,
  type Pause,
  UsagePort,
} from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { rate, setRates, turn, usageAt } from '../../support/usage-host.ts';
import { usageHost } from './host.ts';

const PAUSE: Pause = {
  period: 'daily',
  level: 'over_hard',
  limitUsd: 5,
  resetsAtMs: Date.parse('2026-12-17T00:00:00Z'),
  timeZone: 'UTC',
};

/** The login `work`, past its $5 hard limit for the day. */
async function overLimit() {
  const { host, ferrets, hooks } = await usageAt({
    config: { 'usage.yaml': { timeZone: 'UTC', budgets: { work: { daily: { hard: 5 } } } } },
  });
  await setRates(host, rate());
  const id = ferretId('a');
  ferrets.add({ id, state: 'working', login: 'work' as never });
  ferrets.setTurnUsage(id, [turn('2026-12-16T11:00:00.000Z', { inputTokens: 1_000_000 })]);
  return { host, hooks, tick: async () => await host.runJob('usage-budget') };
}

describe('the usage state files', () => {
  test('F-0230 the pauses in force are kept in pauses.json under the usage state folder, format 1, and read back', async () => {
    expect([PAUSES_STATE.path, PAUSES_STATE.store, PAUSES_STATE.format]).toEqual(['pauses.json', 'json', 1]);
    expect(manifest.data.state.map(file => file.path)).toContain('pauses.json');
    const { host, tick } = await overLimit();

    await tick();

    const kept = { format: 1, pauses: { work: PAUSE } };
    expect(JSON.parse(host.state('usage').raw(PAUSES_STATE) ?? '')).toEqual(kept);
    const again = await host.restart();
    await again.runJob('usage-restore');
    expect(again.provided(UsagePort).pauses()).toMatchObject([{ login: 'work', pause: PAUSE }]);
    await again.stop();
  });

  test('F-0230 a damaged pauses file is refused, never read as "nothing paused"', async () => {
    const { host, hooks } = await overLimit();
    host.state('usage').plant(PAUSES_STATE, '{ damaged');

    await host.runJob('usage-restore');

    expect(hooks['start.decide']?.({ login: 'work' })).toMatchObject({ allow: false });
    await host.stop();
  });

  test('F-0231 the (login, period) the owner was told about are kept in pause-told.json, format 1, and read back', async () => {
    expect([PAUSE_TOLD_STATE.path, PAUSE_TOLD_STATE.store, PAUSE_TOLD_STATE.format]).toEqual([
      'pause-told.json',
      'json',
      1,
    ]);
    const { host, tick } = await overLimit();
    const told = { format: 1, told: ['work|daily|2026-12-16T00:00:00.000Z'] };

    await tick();
    expect(JSON.parse(host.state('usage').raw(PAUSE_TOLD_STATE) ?? '')).toEqual(told);

    const again = await host.restart();
    await again.runJob('usage-restore');
    await again.runJob('usage-budget');
    expect(again.published.filter(({ event }) => event === BudgetReached.name)).toEqual([]);
    await again.stop();
  });

  test('F-0253 the insights index is a database file the daemon half opens at build, declared as a rebuildable cache', async () => {
    expect([INSIGHTS_STATE.path, INSIGHTS_STATE.store, INSIGHTS_STATE.format]).toEqual([
      'analytics.sqlite',
      'sqlite-cache',
      4,
    ]);
    const { host } = await usageHost();

    expect([...host.state('usage').databases.keys()]).toEqual(['analytics.sqlite']);
    await host.stop();
  });

  test('F-0130 the compaction history is kept in compaction-history.json under the usage state folder, format 1, and read back', async () => {
    const { host, hooks } = await usageHost();
    const history = hooks['ferrets.compaction-history:usage'] as unknown as CompactionHistorySource;
    const entry = { harness: 'claude', durationMs: 42_000, at: '2026-11-14T10:00:00.000Z' } as const;

    expect([COMPACTION_HISTORY_STATE.path, COMPACTION_HISTORY_STATE.store, COMPACTION_HISTORY_STATE.format]).toEqual([
      'compaction-history.json',
      'json',
      1,
    ]);
    expect(manifest.data.state).toContain(COMPACTION_HISTORY_STATE);
    expect(await history.durations('claude', undefined)).toEqual([]);
    await history.record(entry);

    expect(await history.durations('claude', undefined)).toEqual([42_000]);
    expect(JSON.parse(host.state('usage').raw(COMPACTION_HISTORY_STATE) ?? '')).toEqual({
      format: 1,
      entries: [entry],
    });
    // An entry the schema refuses (a run longer than any compaction) is not a record of one.
    expect(CompactionHistoryFileSchema.safeParse({ entries: [{ ...entry, durationMs: 31 * 60_000 }] }).success).toBe(
      false,
    );
  });
});
