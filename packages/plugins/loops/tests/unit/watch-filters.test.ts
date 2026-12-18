/** E13: what a watch asks the Warden's decision port, and when. The meaning of an answer is Part D's (decide.test.ts). */
import { describe, expect, test } from 'bun:test';
import { emptyStats, type WatchDecisionApi, type WatchDecisionRequest } from '../../contract/index.ts';
import { type FilterInput, needsFilter, WatchFilters } from '../../daemon/lib/watch/filters.ts';
import { quiet, spec, virtualClock } from '../support/watch-rig.ts';

const { clock } = virtualClock();
const input = (over: { spec?: Record<string, unknown>; observation?: Record<string, unknown> } = {}): FilterInput => ({
  spec: spec({ rules: [], decisionApi: true, ...over.spec }),
  stats: { ...emptyStats(clock.now()), checks: 3, wakes: 1, quietRun: 2 },
  observation: quiet(clock, { text: 'a reading', ...over.observation }),
});

const port = (answers: { api?: unknown; cheap?: unknown | Error; apiThrows?: boolean } = {}) => {
  const asked: { which: string; request: WatchDecisionRequest }[] = [];
  const api: WatchDecisionApi = {
    decide: async request => {
      asked.push({ which: 'api', request });
      if (answers.apiThrows) throw new Error('down');
      return answers.api ?? null;
    },
    decideCheap: async request => {
      asked.push({ which: 'cheap', request });
      return answers.cheap ?? null;
    },
  };
  const warned: string[] = [];
  return {
    asked,
    warned,
    filters: new WatchFilters(
      () => api,
      what => warned.push(what),
    ),
  };
};

const sure = { verdict: 'quiet', confidence: 0.9 } as const;
const unsure = { verdict: 'quiet', confidence: 0.5 } as const;

describe('needsFilter: only a doubt that a switched-on filter could settle', () => {
  test('rules that hit or pass, a failed probe, a watch with no filter and an empty reading ask nothing', () => {
    expect(needsFilter(input())).toBe(true);
    expect(needsFilter(input({ spec: { rules: [{ kind: 'contains', text: 'ERROR' }] } }))).toBe(false);
    expect(needsFilter(input({ spec: { rules: [{ kind: 'contains', text: 'a reading' }] } }))).toBe(false);
    expect(needsFilter(input({ observation: { status: 'error' } }))).toBe(false);
    expect(needsFilter(input({ spec: { decisionApi: false, modelFilter: false, rules: [{ kind: 'changed' }] } }))).toBe(
      false,
    );
    expect(needsFilter(input({ observation: { text: undefined } }))).toBe(false);
    expect(needsFilter(input({ observation: { text: undefined, value: 3 } }))).toBe(true);
  });
});

describe('WatchFilters.ask', () => {
  test('asks the API with the case, the reading and plain facts', async () => {
    const { filters, asked } = port({ api: sure });
    expect(
      await filters.ask(input({ observation: { exitCode: 0, value: 4, label: 'p99', unit: 'ms', truncated: true } })),
    ).toEqual({
      api: sure,
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.request).toMatchObject({
      case: 'watch',
      text: 'a reading',
      context: {
        facts: {
          probe: 'command',
          checks: 3,
          wakes: 1,
          quietRun: 2,
          exitCode: 0,
          value: 4,
          label: 'p99',
          unit: 'ms',
          clipped: true,
        },
      },
    });
  });

  test('a confident API verdict is the only ask: the model is not paid for', async () => {
    const { filters, asked } = port({ api: sure, cheap: sure });
    await filters.ask(input({ spec: { modelFilter: true } }));
    expect(asked.map(a => a.which)).toEqual(['api']);
  });

  test('an unsure or missing API verdict falls to the cheap model, when the watch asked for it', async () => {
    const { filters, asked } = port({ api: unsure, cheap: sure });
    expect(await filters.ask(input({ spec: { modelFilter: true } }))).toEqual({ api: unsure, model: sure });
    expect(asked.map(a => a.which)).toEqual(['api', 'cheap']);
    expect(await port({ cheap: sure }).filters.ask(input({ spec: { decisionApi: false, modelFilter: true } }))).toEqual(
      {
        model: sure,
      },
    );
  });

  test('a filter the watch did not switch on is never asked', async () => {
    const { filters, asked } = port({ api: sure, cheap: sure });
    await filters.ask(input({ spec: { decisionApi: false, modelFilter: true } }));
    expect(asked.map(a => a.which)).toEqual(['cheap']);
  });

  test('null, a non-verdict and a throw are all nothing, and a throw is said', async () => {
    expect(await port({ api: null }).filters.ask(input())).toEqual({});
    expect(await port({ api: { verdict: 'maybe', confidence: 2 } }).filters.ask(input())).toEqual({});
    const thrown = port({ apiThrows: true });
    expect(await thrown.filters.ask(input())).toEqual({});
    expect(thrown.warned).toEqual(['a watch filter could not be asked']);
  });

  test('with the Warden off there is nothing to ask', async () => {
    expect(
      await new WatchFilters(
        () => undefined,
        () => undefined,
      ).ask(input()),
    ).toEqual({});
  });
});
