import { describe, expect, it } from 'bun:test';
import { mergeCommandCosts } from '../../../../contract/index.ts';
import {
  commandChart,
  commandSentence,
  commandSheet,
  GROUP_LABELS,
  usdColumnText,
} from '../../../../app/features/commands/commands-model.ts';
import { commandCost, commandRow, KNOWN_GROUPS, SEVEN_KINDS } from '../support/command-cost.ts';

describe('usage#0 what the Commands section says', () => {
  it('names the dearest kind with its share of the input, its runs and its time', () => {
    expect(commandSentence(commandCost(SEVEN_KINDS, { other: 5_000_000 }))).toBe(
      'Tests cost the most: ~$3.20 of $13.03 input, over 41 runs and 1h 12m.',
    );
  });

  it('says "at least" when a figure is a floor, and names what took longest when nothing is priced', () => {
    const floor = commandRow('test', { unpricedRequests: 2 });
    expect(commandSentence(commandCost([floor]))).toStartWith('Tests cost the most: at least ~$3.00, over ');
    expect(commandSentence(commandCost([commandRow('git')], { partial: { why: 'a transcript was cut.' } }))).toContain(
      'at least ~$3.00',
    );
    const nothing = [
      commandRow('build', { usdFirst: null, usdCarried: null, totalMs: 5 * 60_000, runs: 2 }),
      commandRow('test', { usdFirst: null, usdCarried: null, totalMs: 90 * 60_000, runs: 7 }),
    ];
    const sentence = commandSentence(commandCost(nothing, { other: 0 }));
    expect(sentence).toBe('Nothing could be priced. Tests took the longest: 1h 30m over 7 runs.');
  });

  it('is true for one row, for ties, and when the time has no end recorded', () => {
    expect(commandSentence(commandCost([commandRow('git', { runs: 1, totalMs: 400 })]))).toBe(
      'Git costs the most: ~$3.00 of $7.00 input, over 1 run and <1s.',
    );
    const tie = commandSentence(
      commandCost([commandRow('build'), commandRow('test'), commandRow('git', { usdCarried: 1 })]),
    );
    expect(tie).toStartWith('Builds and Tests tie for the most: ~$3.00 each');
    const unended = commandSentence(commandCost([commandRow('test', { runs: 2, totalMs: 0, endUnknown: 2 })]));
    expect(unended).toBe('Tests cost the most: ~$3.00 of $7.00 input, over 2 runs (no end recorded for 2).');
  });

  it('lists the rows dearest first, then Everything else, and the column adds up to the billed input', () => {
    const cost = mergeCommandCosts([
      commandCost(SEVEN_KINDS),
      commandCost(SEVEN_KINDS.slice(0, 3), { other: 1_000_000 }),
    ]);
    const sheet = commandSheet(cost);
    expect(sheet.lines.map(line => line.label)).toEqual([
      'Tests',
      'Builds',
      'Git',
      'Reading files',
      'Searching',
      'Type checks',
      'MCP tools',
    ]);
    const total = sheet.lines.reduce((sum, line) => sum + (line.cost.micros ?? 0), 0) + sheet.elseMicros;
    expect(total).toBe(cost.inputUsdMicros);
    expect(sheet.lines[0]?.runs).toBe(82);
  });

  it('labels every group the contract has', () => {
    for (const group of KNOWN_GROUPS) expect(GROUP_LABELS[group].length).toBeGreaterThan(2);
  });
});

describe('usage#0 donut or bars', () => {
  it('draws the 5 dearest, the rest as one, and Everything else, when every slice is priced', () => {
    const chart = commandChart(commandCost(SEVEN_KINDS));
    if (chart.kind !== 'donut') throw new Error('expected a donut');
    expect(chart.slices.map(slice => slice.label)).toEqual([
      'Tests',
      'Builds',
      'Git',
      'Reading files',
      'Searching',
      'Other kinds (2)',
      'Everything else',
    ]);
    expect(chart.slices.reduce((sum, slice) => sum + slice.value, 0)).toBe(chart.centre);
  });

  it('uses bars and says why when a kind is unpriced, a floor, or the whole is partial', () => {
    for (const cost of [
      commandCost([
        commandRow('test', { usdFirst: null, usdCarried: null, why: 'no price for this model' }),
        commandRow('git'),
      ]),
      commandCost([commandRow('test', { unpricedRequests: 1 })]),
      commandCost([commandRow('test')], { partial: { why: 'a transcript was cut short.' } }),
    ]) {
      const chart = commandChart(cost);
      expect(chart.kind).toBe('bars');
      if (chart.kind === 'bars') expect(chart.why).toStartWith('Bars, not a ring: ');
    }
  });
});

describe('usage#0 what the sentence will not claim', () => {
  const zero = { usdFirst: 0, usdCarried: 0 };

  it('says nothing was billed yet, not "could not be priced", when every price is zero', () => {
    const cost = commandCost([commandRow('test', { ...zero, runs: 3, totalMs: 90_000 })], { other: 5_000_000 });
    expect(commandSentence(cost)).toBe(
      'No command output has been billed yet. Tests took the longest: 1m 30s over 3 runs.',
    );
  });

  it('claims "the most" only of what could be priced, when a row is unpriced or a floor', () => {
    const unpriced = commandRow('test', { usdFirst: null, usdCarried: null, unpricedRequests: 900 });
    const git = commandRow('git', { usdFirst: 10_000, usdCarried: 0 });
    expect(commandSentence(commandCost([git, unpriced]))).toStartWith('Of what could be priced, Git costs the most: ');
    const tied = [commandRow('build'), commandRow('lint'), commandRow('test', { usdFirst: null, usdCarried: null })];
    expect(commandSentence(commandCost(tied))).toStartWith('Of what could be priced, Builds and Lint and format tie');
    expect(commandSentence(commandCost([commandRow('git')]))).toStartWith('Git costs the most');
  });

  it('puts "at least" on the input total when it is cut, and says unpriced rather than $0.00', () => {
    const cut = { partial: { why: 'A transcript was cut short.' } };
    // A floor total is left out of the sentence (the table's last row says "at least"); an exact one is kept.
    expect(commandSentence(commandCost([commandRow('git')], cut))).not.toContain('input');
    expect(commandSheet(commandCost([commandRow('git')], cut)).inputAtLeast).toBe(true);
    expect(commandSentence(commandCost([commandRow('git')]))).toContain('of $7.00 input');
    const nothing = commandCost([commandRow('test', { usdFirst: null, usdCarried: null })], {
      other: 0,
      inputUsdMicros: 0,
      ...cut,
    });
    expect(commandSentence(nothing)).not.toContain('$0');
    const sheet = commandSheet(nothing);
    expect(sheet.inputAtLeast).toBe(true);
    expect(sheet.inputUnpriced).toBe(true);
    expect(commandSheet(commandCost([commandRow('git')])).inputUnpriced).toBe(false);
  });

  it('says "at least" on the time when some runs have no recorded end', () => {
    const row = commandRow('test', { runs: 41, totalMs: 60_000, endUnknown: 40 });
    expect(commandSentence(commandCost([row]))).toContain('over 41 runs and at least 1m 0s.');
  });
});

describe('usage#0 what a row says about its failures and its missing prices', () => {
  it('says a search that "failed" may only have found nothing, and every other kind just failed', () => {
    const sheet = commandSheet(
      commandCost([
        commandRow('search', { runs: 30, failed: 20 }),
        commandRow('test', { failed: 1 }),
        commandRow('git'),
      ]),
    );
    const words = Object.fromEntries(sheet.lines.map(line => [line.group, line.failedWords]));
    expect(words).toEqual({ search: '20 found nothing or failed', test: '1 failed', git: undefined });
  });

  it('counts the requests that had no price in front of the reason, which now comes alone', () => {
    const rows = [
      commandRow('test', { unpricedRequests: 2, why: 'No price is known for this model.' }),
      commandRow('git', { usdFirst: null, usdCarried: null, why: 'A cut transcript.' }),
      commandRow('build'),
    ];
    const reasons = commandSheet(commandCost(rows)).lines.map(line => line.reason);
    // The row without a price comes last.
    expect(reasons).toEqual(['2 requests unpriced: No price is known for this model.', undefined, 'A cut transcript.']);
    expect(commandSheet(commandCost([commandRow('test', { unpricedRequests: 1, why: 'Why.' })])).lines[0]?.reason).toBe(
      '1 request unpriced: Why.',
    );
  });
});

describe('usage#0 the edges of the sentence and the ring', () => {
  it('leaves the input out of the sentence when none was billed, and says no end was recorded for a run that has none', () => {
    const noInput = commandCost([commandRow('git')], { inputUsdMicros: 0 });
    expect(commandSentence(noInput)).toBe('Git costs the most: ~$3.00, over 10 runs and 1m 0s.');
    const unended = commandCost(
      [commandRow('test', { usdFirst: null, usdCarried: null, runs: 2, totalMs: 0, endUnknown: 2 })],
      { other: 0 },
    );
    expect(commandSentence(unended)).toBe(
      'Nothing could be priced. Tests took the longest: no end was recorded over 2 runs.',
    );
  });

  it('draws bars, not a ring, when priced kinds sit in an input of nothing', () => {
    const chart = commandChart(commandCost([commandRow('git')], { inputUsdMicros: 0 }));
    expect(chart).toMatchObject({ kind: 'bars', why: 'Bars, not a ring: no input was priced, so there is no whole.' });
  });
});

describe('usage#0 dollars in a column', () => {
  it('prints one number of decimals per column, "<$0.001" for a real sliver and "$0" for an exact zero', () => {
    const sheet = commandSheet(
      commandCost([
        commandRow('test', { usdFirst: 120_000, usdCarried: 0 }),
        commandRow('git', { usdFirst: 9_000, usdCarried: 400 }),
        commandRow('read', { usdFirst: 20_000, usdCarried: 0 }),
      ]),
    );
    expect(sheet.places).toEqual({ first: 3, carried: 3, cost: 3 });
    expect([120_000, 9_000, 20_000].map(micros => usdColumnText(micros, sheet.places.first))).toEqual([
      '$0.120',
      '$0.009',
      '$0.020',
    ]);
    expect(usdColumnText(400, 3)).toBe('<$0.001');
    expect(usdColumnText(0, 3)).toBe('$0');
    const dollars = commandSheet(commandCost([commandRow('test'), commandRow('git')]));
    expect(dollars.places).toEqual({ first: 2, carried: 2, cost: 2 });
    expect(usdColumnText(1_234_000, 2)).toBe('$1.23');
  });
});

describe('usage#0 "billed yet" only when it is true', () => {
  const zero = { usdFirst: 0, usdCarried: 0 };

  it('says nothing was billed yet only when no row and no request is unpriced', () => {
    const sentence = commandSentence(commandCost([commandRow('git', zero), commandRow('test', zero)]));
    expect(sentence).toStartWith('No command output has been billed yet.');
  });

  it('does not say it when a row is unpriced, or a request was: it says of what could be priced', () => {
    const unpricedRow = [
      commandRow('git', zero),
      commandRow('test', { usdFirst: null, usdCarried: null, unpricedRequests: 3, totalMs: 9_000 }),
    ];
    expect(commandSentence(commandCost(unpricedRow))).toStartWith(
      'Of what could be priced, nothing has been billed yet.',
    );
    const floorRow = [commandRow('git', { ...zero, unpricedRequests: 9 })];
    expect(commandSentence(commandCost(floorRow))).toStartWith('Of what could be priced, nothing has been billed yet.');
    expect(commandSentence(commandCost(unpricedRow))).not.toContain('No command output has been billed');
  });

  it('says "no end was recorded" only for runs with no recorded end, not for a run that ended in under a millisecond', () => {
    const ended = commandCost([commandRow('test', { ...zero, totalMs: 0, endUnknown: 0, runs: 2 })]);
    expect(commandSentence(ended)).toContain('took the longest: <1s over 2 runs.');
    const unended = commandCost([commandRow('test', { ...zero, totalMs: 0, endUnknown: 2, runs: 2 })]);
    expect(commandSentence(unended)).toContain('took the longest: no end was recorded over 2 runs.');
  });
});

describe('usage#0 what could be priced, and where unpriced rows stand', () => {
  it('claims "the most" only of what could be priced when the answer is cut or a row is unpriced, and says nothing more otherwise', () => {
    const cut = { partial: { why: 'A transcript was cut short.' } };
    const lead = 'Of what could be priced, ';
    // Cut: what was not read was not priced either, so one wording is always true.
    expect(commandSentence(commandCost([commandRow('test')], cut))).toStartWith(`${lead}Tests cost the most: `);
    // Unpriced beside it.
    const unpriced = [commandRow('git'), commandRow('test', { usdFirst: null, usdCarried: null })];
    expect(commandSentence(commandCost(unpriced))).toStartWith(`${lead}Git costs the most: `);
    // Both.
    expect(commandSentence(commandCost(unpriced, cut))).toStartWith(`${lead}Git costs the most: `);
    // Neither.
    expect(commandSentence(commandCost([commandRow('git'), commandRow('test', { usdFirst: 1 })]))).toStartWith(
      'Git costs the most: ',
    );
    expect(commandSentence(commandCost([commandRow('test', { unpricedRequests: 1 }), commandRow('git')]))).toStartWith(
      'Tests and Git tie',
    );
  });

  it('puts rows without a price last, in the order the rows were given otherwise', () => {
    const rows = [
      commandRow('test', { usdFirst: 1_000_000, usdCarried: 0 }),
      commandRow('build', { usdFirst: null, usdCarried: null }),
      commandRow('git', { usdFirst: 500_000, usdCarried: 0 }),
    ];
    expect(commandSheet(commandCost(rows)).lines.map(line => line.group)).toEqual(['test', 'git', 'build']);
  });
});
