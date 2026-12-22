import { describe, expect, it } from 'bun:test';
import { mergeCommandCosts } from '../../../../contract/index.ts';
import {
  commandChart,
  commandSentence,
  commandSheet,
  GROUP_LABELS,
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
    expect(commandSentence(commandCost([floor]))).toStartWith(
      'Tests cost the most: at least ~$3.00 of at least $7.00 input,',
    );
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
