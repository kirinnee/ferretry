import { describe, it } from 'bun:test';
import type { FerretSummary, TurnUsage } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { PackTableSchema } from '../../../contract/index.ts';
import {
  contextOf,
  costWhy,
  memoFigures,
  readFigures,
  sumTurns,
  unreadWhy,
  type FigureReaders,
  type PackFigures,
} from '../../../daemon/lib/figures.ts';
import { PACK_TABLE_LIMITS, readPackTable } from '../../../daemon/lib/table.ts';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;
const turn = (n: number, extra: Partial<TurnUsage> = {}): TurnUsage => ({
  turn: n,
  at: at(10),
  inputTokens: 1000,
  outputTokens: 100,
  cacheReadTokens: 900,
  ...extra,
});

describe('sumTurns', () => {
  it('should add input, output and cache reads over every turn', () => {
    should(sumTurns([turn(1), turn(2, { cacheReadTokens: undefined })])).eql({
      inputTokens: 2000,
      outputTokens: 200,
      cachedInputTokens: 900,
      turns: 2,
    });
  });
  it('should refuse a figure that is not a whole count', () => {
    should(sumTurns([turn(1, { inputTokens: 1.5 })])).be.undefined();
  });
});

describe('costWhy', () => {
  it('should say why in each case', () => {
    should(costWhy(false, false)).match(/Usage is off/u);
    should(costWhy(true, true)).match(/a little after a ferret ends/u);
    should(costWhy(false, true)).match(/Priced after the ferret ends/u);
  });
});

describe('contextOf', () => {
  it('should read tokens over the window, now for a live ferret and last for an ended one', () => {
    const evidence = { contextTokens: 84_000, contextWindow: 200_000, contextEndPercent: null };
    should(contextOf(evidence, false).context).eql({ percent: 42, basis: 'now', tokens: 84_000, window: 200_000 });
    should(contextOf(evidence, true).context?.basis).equal('last');
  });
  it('should fall back to the recorded end percent and cap at 100', () => {
    should(contextOf({ contextTokens: null, contextWindow: null, contextEndPercent: 61.234 }, true).context).eql({
      percent: 61.2,
      basis: 'last',
    });
    should(
      contextOf({ contextTokens: 300, contextWindow: 200, contextEndPercent: null }, false).context?.percent,
    ).equal(100);
  });
  it('should say why when it cannot', () => {
    should(contextOf(undefined, false).contextWhy).match(/could not be read/u);
    should(contextOf({ contextTokens: null, contextWindow: null, contextEndPercent: null }, false).contextWhy).match(
      /not reported/u,
    );
  });
});

describe('readFigures', () => {
  const readers = (over: Partial<FigureReaders> = {}): FigureReaders => ({ turns: async () => [turn(1)], ...over });
  it('should carry the priced cost when Usage has one', async () => {
    const figures = await readFigures(readers({ cost: async () => 1.25 }), 'a', true);
    should(figures.spend?.costUsd).equal(1.25);
    should(figures.spend?.costWhy).be.undefined();
  });
  it('should say why the cost is missing, never zero', async () => {
    const live = await readFigures(readers({ cost: async () => undefined }), 'a', false);
    should(live.spend?.costUsd).be.undefined();
    should(live.spend?.costWhy).match(/after the ferret ends/u);
    should((await readFigures(readers(), 'a', false)).spend?.costWhy).match(/Usage is off/u);
  });
  it('should say why there is no spend when the harness cannot be asked or a record is odd', async () => {
    should((await readFigures(readers({ turns: async () => undefined }), 'a', false)).spendWhy).match(
      /cannot be asked/u,
    );
    should(
      (
        await readFigures(
          readers({
            turns: async () => {
              throw new Error('x');
            },
          }),
          'a',
          false,
        )
      ).spendWhy,
    ).match(/cannot be asked/u);
    should(
      (await readFigures(readers({ turns: async () => [turn(1, { outputTokens: -1 })] }), 'a', false)).spend
        ?.outputTokens,
    ).equal(0);
    should(
      (await readFigures(readers({ turns: async () => [turn(1, { inputTokens: 0.5 })] }), 'a', false)).spendWhy,
    ).match(/not whole counts/u);
  });
  it('should tolerate failing cost and evidence readers', async () => {
    const figures = await readFigures(
      readers({
        cost: async () => {
          throw new Error('x');
        },
        evidence: async () => {
          throw new Error('x');
        },
      }),
      'a',
      false,
    );
    should(figures.contextWhy).match(/could not be read/u);
    should(figures.spend?.costWhy).be.a.String();
  });
});

describe('memoFigures', () => {
  it('should read once inside the window, again after it, and keep a priced ended ferret', async () => {
    let now = 0;
    let reads = 0;
    const priced: PackFigures = {
      spend: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, turns: 1, costUsd: 1 },
    };
    const memo = memoFigures(
      async () => {
        reads += 1;
        return priced;
      },
      () => now,
      1000,
    );
    await memo('a', false);
    await memo('a', false);
    should(reads).equal(1);
    now = 2000;
    await memo('a', false);
    should(reads).equal(2);
    await memo('b', true);
    now = 999_999;
    await memo('b', true);
    should(reads).equal(3);
    await memo('b', false);
    should(reads).equal(4);
  });
  it('should re-read an ended ferret that is still unpriced, and forget the oldest past its bound', async () => {
    let now = 0;
    let reads = 0;
    const memo = memoFigures(
      async () => {
        reads += 1;
        return {};
      },
      () => now,
      1000,
      2,
    );
    await memo('a', true);
    now = 5000;
    await memo('a', true);
    should(reads).equal(2);
    await memo('b', true);
    await memo('c', true);
    await memo('a', true);
    should(reads).equal(5);
  });
});

describe('a pack of 60 live and 300 ended ferrets', () => {
  const lead = { ...ferretOf('lead'), role: 'lead' as const };
  function ferretOf(id: string, state: FerretSummary['state'] = 'working', minutesAgo = 5): FerretSummary {
    return {
      id: id as FerretSummary['id'],
      name: id,
      role: 'helper',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work',
      state,
      createdAt: at(300),
      stateAt: at(minutesAgo),
      parent: 'lead' as FerretSummary['parent'],
    };
  }
  it('should read figures for at most the excerpt bound and say why for the rest', async () => {
    const ferrets = [
      lead,
      ...Array.from({ length: 60 }, (_, i) => ferretOf(`live${String(i).padStart(2, '0')}`)),
      ...Array.from({ length: 300 }, (_, i) => ferretOf(`done${String(i).padStart(3, '0')}`, 'stopped', 30)),
    ];
    let reads = 0;
    const table = await readPackTable({
      root: lead,
      ferrets,
      sitrep: async () => ({ lines: [], blockers: 0 }),
      redact: async texts => texts,
      figures: async (_id, ended) => {
        reads += 1;
        return {
          spend: { inputTokens: 10, outputTokens: 1, cachedInputTokens: 5, turns: 1 },
          context: { percent: ended ? 70 : 30, basis: ended ? 'last' : 'now' },
        };
      },
      nowMs: NOW,
    });
    PackTableSchema.parse(table);
    should(table.rows).have.length(360);
    should(reads).equal(PACK_TABLE_LIMITS.excerptRows + 1);
    should(table.self?.depth).equal(0);
    should(table.self?.spend).not.be.undefined();
    const measured = table.rows.filter(row => row.spend !== undefined);
    should(measured).have.length(64);
    const unread = table.rows.find(row => row.spend === undefined);
    should(unread?.spendWhy).equal(unreadWhy(64).spendWhy);
    should(table.rows.filter(row => row.state !== 'ended' && row.spend === undefined)).have.length(0);
  });
  it('should show no spend fields at all when no reader is wired', async () => {
    const table = await readPackTable({
      root: lead,
      ferrets: [lead, ferretOf('a')],
      sitrep: async () => undefined,
      redact: async texts => texts,
      nowMs: NOW,
    });
    should(table.rows[0]?.spend).be.undefined();
    should(table.rows[0]?.spendWhy).be.undefined();
  });
  it('should list a row with a why when its figures reader throws', async () => {
    const table = await readPackTable({
      root: lead,
      ferrets: [lead, ferretOf('a')],
      sitrep: async () => undefined,
      redact: async texts => texts,
      figures: async () => {
        throw new Error('boom');
      },
      nowMs: NOW,
    });
    should(table.rows[0]?.spendWhy).match(/Not read/u);
  });
});
