import { describe, expect, test } from 'bun:test';
import { Flights } from '../../agent/phones/flights.ts';

const hung = () => {
  let finish: (value: number) => void = () => undefined;
  const promise = new Promise<number>(done => {
    finish = done;
  });
  return { promise, finish };
};

describe('the calls in flight, counted outside any phone', () => {
  test('a phone may have at most its own number of calls, and the worker at most its total; a refusal starts nothing', async () => {
    const flights = new Flights(2, 3);
    const a = [hung(), hung(), hung()];
    expect(flights.start('a', () => a[0]?.promise ?? Promise.resolve(0))).toBeDefined();
    expect(flights.start('a', () => a[1]?.promise ?? Promise.resolve(0))).toBeDefined();
    let started = false;
    expect(
      flights.start('a', () => {
        started = true;
        return Promise.resolve(0);
      }),
    ).toBeUndefined();
    expect(started).toBe(false);
    expect(flights.start('b', () => a[2]?.promise ?? Promise.resolve(0))).toBeDefined();
    expect(flights.start('c', () => Promise.resolve(0))).toBeUndefined(); // the worker's total
    expect([flights.count('a'), flights.count('b'), flights.total]).toEqual([2, 1, 3]);
  });

  test('a call is counted until it SETTLES (its child has ended), then freed; a call that throws is freed too', async () => {
    const flights = new Flights(1, 5);
    const one = hung();
    const running = flights.start('a', () => one.promise);
    expect(flights.start('a', () => Promise.resolve(1))).toBeUndefined();
    one.finish(1);
    await running;
    expect(flights.total).toBe(0);
    expect(flights.count('a')).toBe(0);
    expect(() =>
      flights.start('a', () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(flights.total).toBe(0);
    await flights.start('a', () => Promise.reject(new Error('later')))?.catch(() => undefined);
    expect(flights.total).toBe(0);
  });
});
