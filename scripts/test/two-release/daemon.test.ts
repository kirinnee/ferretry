import { describe, expect, it } from 'bun:test';
import { type ApiRequest, jsonResponse } from '../../../packages/core/kernel/contract/http.ts';
import type { PersonWouldPass } from '../../../packages/core/kernel/contract/route.ts';
import { meterRoutes } from './daemon.ts';

/**
 * THE ROUTE COUNTER OF THE TEST DAEMON changes nothing of a call. A press on Allow reaches the dispatcher with the owner's yes beside the request:
 * dropped here, the plain call ran in every walk with this rig, and not what the question held.
 */
const request = (arrival: ApiRequest['arrival']): ApiRequest => ({
  method: 'POST',
  path: '/v1/ferrets',
  query: new Map(),
  headers: new Map(),
  arrival,
  text: () => Promise.resolve(''),
});
const yes: PersonWouldPass = {
  act: 'to start a ferret',
  capability: { capability: 'fleet' as never, axis: 'use' },
  longest: 200,
  run: () => Promise.resolve(jsonResponse({ told: 'done' })),
};

describe('the route counter of the test daemon', () => {
  it.each([
    ['a session, which it counts', { kind: 'session' } as never, 1],
    ['this machine, which it does not count', { kind: 'local', privileged: false } as never, 0],
  ])('hands on everything a call brings: %s', async (_what, arrival, counted) => {
    const seen: unknown[][] = [];
    const host: Parameters<typeof meterRoutes>[0] = {
      dispatcher: {
        dispatch: (...given) => {
          seen.push(given);
          return Promise.resolve(jsonResponse({}));
        },
      },
    };
    const meter = meterRoutes(host);
    await host.dispatcher.dispatch(request(arrival), undefined, yes);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toMatchObject({ method: 'POST', path: '/v1/ferrets' });
    expect(seen[0]?.slice(1)).toEqual([undefined, yes]);
    expect(meter.entries()).toHaveLength(counted);
  });
});
