import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { NumbersTold } from '../../../daemon/lib/credentials/numbers-told.ts';
import { login } from '../cli/fakes.ts';

const START = Date.parse('2026-10-13T08:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number): never => new Date(ms).toISOString() as never;

/** One login whose week stands at `percent`, read `at` minutes after the start. */
const week = (percent: number | undefined, at: number, resets = START + 2_880 * MIN, id = 'a'): LoginView =>
  login({
    id,
    usage: {
      fiveHour: {},
      weekly: { ...(percent === undefined ? {} : { usedPercent: percent }), resetsAt: iso(resets) },
      at: iso(START + at * MIN),
    },
  });

const keyLogin = (percent: number, at: number): LoginView =>
  login({
    id: 'key',
    usage: {
      fiveHour: {},
      weekly: {},
      provider: {
        source: 'zai-coding-plan',
        via: 'endpoint',
        windows: [{ label: 'Weekly', usedPercent: percent }],
        exhausted: false,
        unverified: false,
        at: iso(START + at * MIN),
      } as never,
    },
  });

describe('NumbersTold: a new number is told once', () => {
  it('takes the first list as told, then names a login whose number moved, once', () => {
    const told = new NumbersTold();
    expect(told.newIn([week(40, 0), week(7, 0, undefined, 'b')])).toEqual([]);
    expect(told.newIn([week(41, 1), week(7, 1, undefined, 'b')])).toEqual(['a']);
    expect(told.newIn([week(41, 1), week(7, 1, undefined, 'b')])).toEqual([]);
  });

  it('says nothing for a newer time alone, for less than a whole percent, or for a refill time that wanders', () => {
    const told = new NumbersTold();
    told.newIn([week(40, 0)]);
    expect(told.newIn([week(40, 9)])).toEqual([]);
    expect(told.newIn([week(40.3, 10)])).toEqual([]);
    expect(told.newIn([week(40, 11, START + 2_884 * MIN)])).toEqual([]);
    expect(told.newIn([week(40, 12, START + 2_950 * MIN)])).toEqual(['a']);
  });

  it('tells a number that came, and one that went', () => {
    const told = new NumbersTold();
    told.newIn([week(undefined, 0)]);
    expect(told.newIn([week(0, 1)])).toEqual(['a']);
    expect(told.newIn([week(undefined, 2)])).toEqual(['a']);
  });

  it('never goes back: a list begun before the newer number was told says nothing, and the newer one stays told', () => {
    const told = new NumbersTold();
    told.newIn([week(40, 0)]);
    expect(told.newIn([week(44, 5)])).toEqual(['a']);
    expect(told.newIn([week(40, 0)])).toEqual([]);
    expect(told.newIn([week(44, 5)])).toEqual([]);
  });

  it('follows a login that is a key by its provider’s windows', () => {
    const told = new NumbersTold();
    told.newIn([keyLogin(10, 0)]);
    expect(told.newIn([keyLogin(11, 1)])).toEqual(['key']);
    expect(told.newIn([keyLogin(11, 2)])).toEqual([]);
  });

  it('leaves a login that arrives or goes to its own word', () => {
    const told = new NumbersTold();
    told.newIn([week(40, 0)]);
    expect(told.newIn([week(40, 0), week(9, 1, undefined, 'b')])).toEqual([]);
    expect(told.newIn([week(9, 1, undefined, 'b')])).toEqual([]);
  });

  it('is bounded by the numbers themselves: an hour of looks every second from 0 to 60 percent is 60 words', () => {
    const told = new NumbersTold();
    let words = 0;
    for (let second = 0; second <= 3_600; second += 1) words += told.newIn([week(second / 60, second / 60)]).length;
    expect(words).toBe(60);
  });
});
