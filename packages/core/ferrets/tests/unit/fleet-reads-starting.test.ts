import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import fleetReads from '../../daemon/features/fleet-reads.feature.ts';
import type { FerretsContext } from '../../daemon/features/types.ts';

// PE-pattern F7: at 10,000 sessions the first GET /v1/ferrets during boot waited on `ready()` with no bound and Bun's 10 s
// socket timeout dropped it with no answer (measured: 3 calls dropped at 12 s). It must say "still starting" instead.
const STARTING = 'the daemon is still starting; try again in a moment';

function listRoute(ready: () => Promise<void>) {
  const clock = fixedClock();
  const context = {
    kernel: { clock },
    registry: {},
    service: { list: async () => [] },
    ready,
    storeLoaded: Promise.resolve(),
    outdated: { marks: { list: async (live: unknown) => live } },
    late: {},
  } as unknown as FerretsContext;
  const route = fleetReads.register(context)?.routes?.['GET /v1/ferrets'];
  if (route === undefined) throw new Error('GET /v1/ferrets is not registered');
  return { clock, route };
}

const call = { request: { headers: new Map<string, string>(), build: 'test' } } as never;

test('F7 GET /v1/ferrets answers 503 "still starting" when the records have not loaded within the bound', async () => {
  const { clock, route } = listRoute(() => new Promise<void>(() => {}));
  const answered = route(call).then(
    () => undefined,
    (error: unknown) => error,
  );
  await clock.advance(milliseconds(30_000));
  const error = await Promise.race([
    answered,
    new Promise<'unanswered'>(resolve => setTimeout(resolve, 200, 'unanswered')),
  ]);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 503, code: 'daemon_starting', message: STARTING });
});

test('F7 GET /v1/ferrets still answers the list once the records load inside the bound', async () => {
  let load: () => void = () => {};
  const { clock, route } = listRoute(() => new Promise<void>(resolve => (load = resolve)));
  const answered = route(call);
  await clock.advance(milliseconds(1_000));
  load();
  const response = await answered;
  expect(response.status).toBe(200);
});
