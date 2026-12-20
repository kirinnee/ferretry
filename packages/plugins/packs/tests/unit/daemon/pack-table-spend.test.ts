import { describe, it } from 'bun:test';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { PackTableSchema } from '../../../contract/index.ts';
import {
  contextOf,
  memoFigures,
  type PackFigures,
  readFigures,
  spendOf,
  unreadWhy,
} from '../../../daemon/lib/figures.ts';
import { PACK_TABLE_LIMITS, readPackTable, SPEND_HIDDEN_WHY } from '../../../daemon/lib/table.ts';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;

const read = (extra: Partial<Extract<SessionSpend, { status: 'read' | 'partial' }>> = {}): SessionSpend => ({
  status: 'read',
  turns: 4,
  calls: 9,
  inputTokens: 1_000,
  cachedInputTokens: 900,
  outputTokens: 100,
  cost: { usdMicros: 1_250_000, unpricedCalls: 0 },
  ...extra,
});

describe('spendOf: Usage’s reading of a session, as a row says it', () => {
  it('should carry the gross counts and the priced cost of a read session', () => {
    should(spendOf(read(), 'none')).eql({
      spend: { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 900, turns: 4, costUsd: 1.25 },
    });
  });
  it('should call a cost with unpriced calls a floor, and say why', () => {
    const floor = spendOf(read({ cost: { usdMicros: 500_000, unpricedCalls: 2, why: 'No rate for gpt-x.' } }), 'none');
    should(floor.spend).containEql({ costUsd: 0.5, unpricedCalls: 2, costWhy: 'No rate for gpt-x.' });
    const unsaid = spendOf(read({ cost: { usdMicros: 500_000, unpricedCalls: 3 } }), 'none');
    should(unsaid.spend?.costWhy).equal('3 of its calls could not be priced.');
  });
  it('should show no cost, only why, when nothing could be priced', () => {
    const none = spendOf(read({ cost: { usdMicros: 0, unpricedCalls: 5, why: 'No model was named.' } }), 'none');
    should(none.spend?.costUsd).be.undefined();
    should(none.spend?.costWhy).equal('No model was named.');
    should(none.spend?.inputTokens).equal(1_000);
  });
  it('should mark a part-read session as partial with the reason, and keep its counts as a floor', () => {
    const part = spendOf(read({ status: 'partial', note: 'Read 40% so far.' }), 'none');
    should(part.spend?.partial).equal('Read 40% so far.');
    should(spendOf(read({ status: 'partial' }), 'none').spend?.partial).match(/only part/u);
  });
  it('should give pending and unreadable sessions no counts and no cost, only a sentence', () => {
    should(spendOf({ status: 'pending', note: 'Queued.' }, 'none')).eql({ spendWhy: 'Queued.' });
    should(spendOf({ status: 'unreadable', note: 'The file is gone.' }, 'none')).eql({
      spendWhy: 'The file is gone.',
    });
  });
  it('should say why when Usage gave no reading at all', () => {
    should(spendOf(undefined, 'Usage is off.')).eql({ spendWhy: 'Usage is off.' });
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
  it('should read the context from the state document', async () => {
    const figures = await readFigures(
      { evidence: async () => ({ contextTokens: 100, contextWindow: 200, contextEndPercent: null }) },
      'a',
      false,
    );
    should(figures.context?.percent).equal(50);
  });
  it('should say why when no reader is wired or it fails', async () => {
    should((await readFigures({}, 'a', false)).contextWhy).match(/could not be read/u);
    const failing = await readFigures(
      {
        evidence: async () => {
          throw new Error('x');
        },
      },
      'a',
      false,
    );
    should(failing.contextWhy).match(/could not be read/u);
  });
});

describe('memoFigures', () => {
  it('should read once inside the window and again after it', async () => {
    let now = 0;
    let reads = 0;
    const memo = memoFigures(
      async () => {
        reads += 1;
        return {};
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
    await memo('a', true);
    should(reads).equal(3);
  });
  it('should share a read that is still under way, so two askers cost one read', async () => {
    let reads = 0;
    let release: (figures: PackFigures) => void = () => {};
    const memo = memoFigures(
      () => {
        reads += 1;
        return new Promise<PackFigures>(done => {
          release = done;
        });
      },
      () => 0,
      1000,
    );
    const first = memo('a', false);
    const second = memo('a', false);
    should(reads).equal(1);
    release({ contextWhy: 'x' });
    should(await first).eql(await second);
  });
  it('should not keep a failed read, and forget the oldest past its bound', async () => {
    let reads = 0;
    const failing = memoFigures(
      async () => {
        reads += 1;
        throw new Error('down');
      },
      () => 0,
      1000,
    );
    await failing('a', false).catch(() => undefined);
    await failing('a', false).catch(() => undefined);
    should(reads).equal(2);
    const bounded = memoFigures(
      async () => {
        reads += 1;
        return {};
      },
      () => 0,
      1000,
      2,
    );
    reads = 0;
    await bounded('a', true);
    await bounded('b', true);
    await bounded('c', true);
    await bounded('a', true);
    should(reads).equal(4);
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
    let spendCalls = 0;
    const table = await readPackTable({
      root: lead,
      ferrets,
      sitrep: async () => ({ lines: [], blockers: 0 }),
      redact: async texts => texts,
      figures: async (_id, ended) => {
        reads += 1;
        return { context: { percent: ended ? 70 : 30, basis: ended ? 'last' : 'now' } };
      },
      // Usage answers the whole pack in ONE call, from memory: every member has its own reading, however many there are.
      spend: async ids => {
        spendCalls += 1;
        return new Map(ids.map(id => [id, read()] as const));
      },
      nowMs: NOW,
    });
    PackTableSchema.parse(table);
    should(table.rows).have.length(360);
    should(reads).equal(PACK_TABLE_LIMITS.excerptRows + 1);
    should(spendCalls).equal(1);
    should(table.self?.depth).equal(0);
    should(table.rows.filter(row => row.spend !== undefined)).have.length(360);
    const unread = table.rows.find(row => row.context === undefined);
    should(unread?.contextWhy).equal(unreadWhy(64).contextWhy);
    should(unread?.spendWhy).be.undefined();
  });
  it('should say, on every row, why there is no spend when Usage is off, cannot be asked, or left a session out', async () => {
    const base = {
      root: lead,
      ferrets: [lead, ferretOf('a')],
      sitrep: async () => undefined,
      redact: async (t: readonly string[]) => t,
      nowMs: NOW,
    };
    const off = await readPackTable({ ...base, spend: async () => undefined });
    should(off.rows[0]?.spendWhy).match(/Usage is off/u);
    should(off.self?.spendWhy).match(/Usage is off/u);
    const down = await readPackTable({
      ...base,
      spend: async () => {
        throw new Error('down');
      },
    });
    should(down.rows[0]?.spendWhy).match(/could not be asked/u);
    const left = await readPackTable({ ...base, spend: async () => new Map([['lead', read()]]) });
    should(left.rows[0]?.spendWhy).match(/gave no reading/u);
    should(left.self?.spend?.costUsd).equal(1.25);
    const part = await readPackTable({
      ...base,
      spend: async () => new Map([['a', { status: 'pending' as const, note: 'Queued.' }]]),
    });
    should(part.rows[0]?.spendWhy).equal('Queued.');
    should(part.rows[0]?.spend).be.undefined();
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
    should(table.rows[0]?.contextWhy).be.undefined();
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
    should(table.rows[0]?.contextWhy).match(/Not read/u);
  });
});

describe('spend is shown only for the members the caller may read', () => {
  const lead = ferretOf('lead');
  function ferretOf(id: string): FerretSummary {
    return {
      id: id as FerretSummary['id'],
      name: id,
      role: 'helper',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work',
      state: 'working',
      createdAt: at(300),
      stateAt: at(5),
      ...(id === 'lead' ? {} : { parent: 'lead' as FerretSummary['parent'] }),
    };
  }
  const base = {
    root: lead,
    ferrets: [lead, ferretOf('mine'), ferretOf('theirs')],
    sitrep: async () => undefined,
    redact: async (texts: readonly string[]) => texts,
    nowMs: NOW,
  };

  it('should never ask Usage for a member the caller may not read, and send no number for it', async () => {
    const asked: string[][] = [];
    const table = await readPackTable({
      ...base,
      mayReadSpend: id => id === 'mine',
      spend: async ids => {
        asked.push([...ids]);
        return new Map(ids.map(id => [id, read()] as const));
      },
    });
    PackTableSchema.parse(table);
    should(asked).eql([['mine']]);
    const theirs = table.rows.find(row => row.id === 'theirs');
    should(theirs?.spend).be.undefined();
    should(theirs?.spendHidden).equal(true);
    should(theirs?.spendWhy).equal(SPEND_HIDDEN_WHY);
    should(table.self?.spendHidden).equal(true);
    should(table.rows.find(row => row.id === 'mine')?.spend?.costUsd).equal(1.25);
    should(table.rows.find(row => row.id === 'mine')?.spendHidden).be.undefined();
  });
  it('should not call Usage at all when the caller may read none of the pack', async () => {
    let calls = 0;
    const table = await readPackTable({
      ...base,
      mayReadSpend: () => false,
      spend: async () => {
        calls += 1;
        return new Map();
      },
    });
    should(calls).equal(0);
    should(table.rows.every(row => row.spendHidden === true && row.spend === undefined)).be.true();
  });
  it('should read every member when no rule is given (a person’s table)', async () => {
    const table = await readPackTable({ ...base, spend: async ids => new Map(ids.map(id => [id, read()] as const)) });
    should(table.rows.every(row => row.spend !== undefined && row.spendHidden === undefined)).be.true();
  });
});
