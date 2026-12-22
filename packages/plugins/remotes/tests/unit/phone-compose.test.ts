import { describe, expect, test } from 'bun:test';
import { phoneLane } from '../../agent/phones/compose.ts';
import { Flights } from '../../agent/phones/flights.ts';
import type { ServePhonesConfig } from '../../agent/phones/serve.ts';
import { daemonEnd } from '../support/phone-lane.ts';

/**
 * THE CALLS IN FLIGHT BELONG TO THE WORKER, NOT TO A LINK, as `phoneLane` (the one composition `fyw run` calls) builds it: every link
 * it serves is given the SAME `Flights`, which `phoneLane` made itself. (A call that outlives its link cannot be made here: on Bun
 * a killed call settles when the kill is SENT, so the count is freed at once while the child ends a moment later; the behaviour over a
 * redial is proved in `phone-serve.test.ts` with a `Flights` shared by two links. What protects a close or a redial is the kill.)
 */
describe('one set of calls in flight for the whole worker, through the composition', () => {
  test('every link gets the same Flights, made by the composition; another worker has its own', () => {
    const seen: ServePhonesConfig[] = [];
    const spy = (config: ServePhonesConfig) => {
      seen.push(config);
      return () => undefined;
    };
    const ports = { environment: {}, timer: () => () => undefined, now: Date.now, say: () => undefined };
    const worker = phoneLane(ports, spy);
    worker(daemonEnd().worker, ['android']);
    worker(daemonEnd().worker, ['android']);
    const another = phoneLane(ports, spy);
    another(daemonEnd().worker, ['android']);
    expect(seen.length).toBe(3);
    expect(seen[0]?.flights).toBeInstanceOf(Flights);
    expect(seen[1]?.flights).toBe(seen[0]?.flights);
    expect(seen[2]?.flights).not.toBe(seen[0]?.flights);
  });
});
