import { describe, expect, it } from 'bun:test';
import {
  commandsSummary,
  compareSummary,
  fixedSummary,
  growthSummary,
  inputSummary,
  insightsSummary,
  repeatsSummary,
  subFerretsSummary,
  toolsSummary as contextToolsSummary,
  turnsSummary,
} from '../../../app/features/context/context-summaries.ts';
import { heaviestSummary, slowestSummary, toolsSummary } from '../../../app/features/time/calls-model.ts';
import { handoffSummary, packTableSummary, packTimelineSummary } from '../../../app/features/time/pack-model.ts';
import { fetchRunningCost } from '../../../app/features/analytics/running-now-api.ts';
import { GROUP_LABELS } from '../../../app/features/commands/commands-model.ts';
import { tokensText, usdText } from '../../../app/features/context/format.ts';
import { commandCost, SEVEN_KINDS } from './support/command-cost.ts';
import { contextAnalysis } from './support/context-analysis.ts';
import { fakeClient } from './support/client.ts';
import { timeCalls } from './support/time-calls.ts';
import { timePack } from './support/time-pack.ts';

const nbsp = (text: string): string => text.replaceAll('\u00a0', ' ');

describe('usage#0 the closed line of a Context section', () => {
  it('answers each section in a few words from what the page already holds', () => {
    const analysis = contextAnalysis();
    // The words are the page's own figures: a wrong word or a wrong number fails here, not only a missing one.
    expect(growthSummary(analysis)).toBe(
      `Peak ${tokensText(analysis.kpis.peak?.tokens ?? 0)}${
        analysis.kpis.peak?.window == null ? '' : ` of a ${tokensText(analysis.kpis.peak.window)} window`
      }, ${analysis.compactionsTotal === 0 ? 'never compacted' : `${String(analysis.compactionsTotal)} compaction${analysis.compactionsTotal === 1 ? '' : 's'}`}`,
    );
    const top = [...analysis.inputSources].sort((x, y) => y.sharePercent - x.sharePercent)[0];
    expect(inputSummary(analysis)).toContain(`${String(Math.round(top?.sharePercent ?? 0))}`);
    expect(turnsSummary(analysis)).toBe(
      `${String(analysis.turnsTotal)} turns, the dearest ${usdText(analysis.costliest[0]?.costUsdMicros ?? 0)}`,
    );
    const withCommands = { ...analysis, commands: commandCost(SEVEN_KINDS) };
    expect(commandsSummary(withCommands)).toBe(
      `${String(withCommands.commands.rows.length)} kinds of command, the dearest: ${GROUP_LABELS[withCommands.commands.rows[0]!.group]}`,
    );
    const heaviest = [...analysis.tools].sort((x, y) => y.returned.tokens - x.returned.tokens)[0];
    expect(contextToolsSummary(analysis)).toBe(
      `${String(analysis.tools.length)} tools, most results from ${heaviest?.tool ?? ''}`,
    );
    expect(insightsSummary(analysis)).toBe(
      `${String(analysis.insights.length)} suggestions, the first: ${analysis.insights[0]?.title ?? ''}`,
    );
    expect(repeatsSummary({ ...analysis, repeatsTotal: 3 })).toBe('3 files read more than once');
    expect(subFerretsSummary({ ...analysis, subFerretsTotal: 2 })).toBe('2 sub-ferrets');
    // The measured first request (31.0k, with the system prompt and the built-in tools) is the number, not the sum of the parts.
    expect(fixedSummary(analysis)).toBe('31.0k before any work, 5 items recorded');
    expect(fixedSummary({ ...analysis, fixedLoad: { ...analysis.fixedLoad, firstRequest: null } })).toMatch(
      /^At least ~[\d.]+k before any work, 5 items recorded$/u,
    );
    expect(compareSummary({ ...analysis, compare: { status: 'ok', packs: 4, needed: 3 } as never })).toBe(
      'Compared with 4 packs of yours',
    );
  });

  it('says what is missing in words, never 0', () => {
    const base = contextAnalysis();
    expect(growthSummary({ ...base, kpis: { ...base.kpis, peak: null } })).toBe('No size was recorded.');
    expect(inputSummary({ ...base, inputSources: [] })).toBe('No input was billed.');
    expect(commandsSummary({ ...base, commands: { ...base.commands, rows: [] } })).toBe('No command ran.');
    expect(contextToolsSummary({ ...base, tools: [] })).toBe('No tool was called.');
    expect(repeatsSummary({ ...base, repeatsTotal: 0 })).toBe('Nothing was read twice.');
    expect(repeatsSummary({ ...base, repeatsTotal: 1 })).toBe('1 file read more than once');
    expect(subFerretsSummary({ ...base, subFerretsTotal: 0 })).toBe('No sub-ferrets.');
    expect(subFerretsSummary({ ...base, subFerretsTotal: 1 })).toBe('1 sub-ferret');
    expect(insightsSummary({ ...base, insights: [] })).toBe('Nothing to change.');
    expect(turnsSummary({ ...base, costliest: [], turnsTotal: 1 })).toBe('1 turn');
    expect(growthSummary({ ...base, compactionsTotal: 0 })).toContain('never compacted');
    expect(growthSummary({ ...base, compactionsTotal: 2 })).toContain('2 compactions');
    expect(
      growthSummary({
        ...base,
        kpis: { ...base.kpis, peak: { ...(base.kpis.peak as object), window: null } as never },
      }),
    ).not.toContain('window');
    expect(compareSummary({ ...base, compare: { status: 'few', packs: 1, needed: 3 } as never })).toBe(
      'Needs 3 packs to compare, has 1',
    );
    expect(fixedSummary({ ...base, fixedLoad: { ...base.fixedLoad, record: { status: 'none' } as never } })).toBe(
      'Not recorded for this launch.',
    );
  });
});

describe('usage#0 the closed line of a Time calls or pack section', () => {
  it('says how many calls and the slowest, the heaviest, and the busiest tool', () => {
    const calls = timeCalls();
    expect(nbsp(slowestSummary(calls))).toContain('the slowest took 12 min');
    expect(heaviestSummary(calls)).toMatch(/^Heaviest: /u);
    expect(toolsSummary(calls)).toMatch(/^3 tools, most time in /u);
    expect(nbsp(slowestSummary({ ...calls, slowest: [], callsTotal: 1 }))).toBe('1 call');
    expect(heaviestSummary({ ...calls, heaviest: [] })).toBe('No command was measured.');
    expect(toolsSummary({ ...calls, tools: [] })).toBe('No tool was called.');
  });

  it('says how many ferrets, over how long, and how many handoffs', () => {
    const pack = timePack();
    expect(nbsp(packTimelineSummary(pack, 'time'))).toMatch(/^\d+ ferrets over /u);
    expect(packTimelineSummary(pack, 'cost')).toContain('as wide as their cost');
    expect(packTableSummary(pack)).toBe(`${String(pack.lanes.length)} ferrets, one row each`);
    expect(packTableSummary({ ...pack, lanesTotal: pack.lanes.length + 4 })).toContain(
      `(of ${String(pack.lanes.length + 4)})`,
    );
    expect(handoffSummary(pack)).toMatch(/^\d+ handoffs? between \d+ ferrets$/u);
  });
});

describe('usage#0 reading what is running now', () => {
  it('asks the daemon once, quietly, with no ferret named, and checks the answer', async () => {
    const none = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
    const client = fakeClient({
      'GET /v1/usage/cost': () => ({
        v: 1,
        computedAt: '2026-12-22T19:42:00.000Z',
        estimate: true,
        note: 'At list prices.',
        windows: { '1h': none, '24h': none, '7d': none },
        sessions: [],
        leads: [],
        logins: [],
        models: [],
        coverage: { sessions: 0, read: 0, partial: 0, pending: 0, unreadable: 0, omitted: 0, notAsked: 0 },
      }),
    });
    const answer = await fetchRunningCost(client);
    expect(answer.sessions).toEqual([]);
    expect(client.calls[0]).toMatchObject({ route: 'GET /v1/usage/cost' });
    expect(client.calls[0]?.query).toEqual({});
    const signal = new AbortController().signal;
    await fetchRunningCost(client, signal);
    expect(client.calls).toHaveLength(2);
    const broken = fakeClient({ 'GET /v1/usage/cost': () => ({ sessions: 'no' }) });
    await expect(fetchRunningCost(broken)).rejects.toThrow();
  });
});
