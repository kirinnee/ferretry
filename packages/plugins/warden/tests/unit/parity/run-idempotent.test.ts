import { describe, expect, test } from 'bun:test';
import { owner } from '@ferretry/kernel/testing';
import { wardenHost } from './host.ts';

const MINUTE = 60_000;
const run = (host: Awaited<ReturnType<typeof wardenHost>>['host'], requestId?: string) =>
  host.request('POST', '/v1/warden/run', {
    body: { spawn: false },
    as: owner(),
    ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
  });

describe('POST /v1/warden/run is exactly-once per request id (CORE-8b)', () => {
  test('the same request id twice is one sweep, and the second answer is the first one replayed', async () => {
    const { host, clock } = await wardenHost();

    const first = await run(host, 'run-1');
    await clock.advance(5 * MINUTE);
    const again = await run(host, 'run-1');
    const fresh = await run(host, 'run-2');

    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers.get('x-fy-replayed')).toBe('true');
    // The sweep did not run again: the stored answer (and its `sweptAt`) comes back, while a new id sweeps afresh.
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(fresh.json<{ sweptAt: string }>().sweptAt).not.toBe(first.json<{ sweptAt: string }>().sweptAt);
  });

  test('a run without a request id is refused and sweeps nothing', async () => {
    const { host } = await wardenHost();

    const refused = await run(host);

    expect(refused.status).toBe(400);
    expect(refused.json<{ code: string }>().code).toBe('missing_request_id');
  });
});
