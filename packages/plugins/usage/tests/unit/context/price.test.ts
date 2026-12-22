import { expect, test } from 'bun:test';
import { callPricer } from '../../../daemon/lib/context/price.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';

const gpt = CATALOG[2] as (typeof CATALOG)[number];
const SPLIT = 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts';
const call = { model: 'sonnet-x', at: T0, input: 100, cacheRead: 0, cacheWrite: 0, output: 10 };

test.each([
  [
    'a time nobody can read, named before a missing model',
    { ...call, at: Number.NaN, model: undefined },
    'the request has no readable timestamp for price selection',
  ],
  ['no model named', { ...call, model: undefined }, 'the transcript names no model for this call'],
  [
    'a model the catalog never priced',
    { ...call, model: 'nobody-x' },
    'no price for nobody-x in the rate catalog at that time',
  ],
  ['a cache write Claude did not split', { ...call, cacheWrite: 50 }, SPLIT],
  ['a cache write whose parts do not add up', { ...call, cacheWrite: 50, cacheWrite5m: 20, cacheWrite1h: 20 }, SPLIT],
  [
    'reasoning on a model with no reasoning price',
    { ...call, model: 'gpt-noreason', reasoning: 5 },
    'the catalog has no reasoning price for gpt-noreason',
  ],
  [
    'a cache write on a model with no cache-write price',
    { ...call, model: 'gpt-x', cacheWrite: 5 },
    'the catalog has no cache-write price for gpt-x',
  ],
  [
    'more reasoning than output',
    { ...call, model: 'gpt-x', reasoning: 50 },
    'the request’s token counts cannot be priced',
  ],
])('a call with %s has no price and says why', (_name, tokens, why) => {
  const catalog = CATALOG.map(row => (row === gpt ? { ...row, rates: { ...row.rates, cacheWrite: null } } : row));
  expect(callPricer(catalog)(tokens)).toEqual({ why });
});

test('a call that can be priced is priced in whole micros', () => {
  expect(callPricer(CATALOG)(call)).toMatchObject({ micros: expect.any(Number) as number });
});
