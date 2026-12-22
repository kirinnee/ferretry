import { expect, test } from 'bun:test';
import type { MachineHealth } from '@ferretry/kernel/contract';
import { systemHandler } from '../../../daemon/routes/system.ts';

const call = (credential?: unknown) =>
  ({ request: { query: new Map(), headers: { get: () => undefined } }, params: new Map(), credential }) as never;
const reads: string[] = [];
const deps = (over: Record<string, unknown> = {}) =>
  ({
    nowMs: () => Date.UTC(2026, 11, 22, 18),
    loop: {
      pressure: () => ({ loadPerCpu: 0.1, daemonRssBytes: 1 }),
      machineHold: () => ({ shedOptional: false, holdStarts: false, reason: 'healthy' }),
    },
    history: { rows: () => [] },
    terminals: () => ({ ferretMemory: async () => ({ known: false, why: 'limits-off' }) }),
    // Only these two reads exist: a route that asked a ferret for anything else would throw here.
    ferrets: {
      list: async () => (reads.push('list'), [{ id: 'f1', name: 'alpha', state: 'running' }]),
      waitingRestarts: async () => (reads.push('waitingRestarts'), []),
      rosterComplete: async () => (reads.push('rosterComplete'), true),
    },
    ...over,
  }) as never;

test('a ferret is refused: the answer names every other ferret and the machine totals', async () => {
  await expect(systemHandler(deps())(call({ tokenClass: 'ferret', ferret: 'f1' }))).rejects.toMatchObject({
    status: 403,
  });
});

test('a person is answered from the kernel, the watcher and the queue only', async () => {
  const response = await systemHandler(deps())(call({ tokenClass: 'owner' }));
  expect(response.status).toBe(200);
  expect(reads.sort()).toEqual(['list', 'rosterComplete', 'waitingRestarts']);
});

test('a source that throws is "not known", not a failed page', async () => {
  const boom = async () => {
    throw new Error('boom');
  };
  const response = await systemHandler(
    deps({ terminals: () => ({ ferretMemory: boom }), ferrets: { list: boom, waitingRestarts: boom } }),
  )(call({ tokenClass: 'owner' }));
  expect(response.status).toBe(200);
});

test('the route awaits no disk: it reads the kernel’s last disk reading and answers at once', async () => {
  let asked = 0;
  const response = await systemHandler(
    deps({
      loop: {
        pressure: () => ({ loadPerCpu: 0.1, daemonRssBytes: 1 }),
        machineHold: () => ({ shedOptional: false, holdStarts: false, reason: 'healthy' }),
        machineStrain: () => ({}),
        machineHealth: (): MachineHealth => {
          asked += 1;
          return { p99Ms: 1 };
        },
      },
    }),
  )(call({ tokenClass: 'owner' }));
  expect(response.status).toBe(200);
  expect(asked).toBe(1);
});

test('a roster that is not complete (a record that cannot be read keeps it false) is "not known", never a short list of ferrets', async () => {
  for (const [rosterComplete, why] of [
    [async () => false, 'loading'],
    [undefined, 'unavailable'],
  ] as const) {
    const response = await systemHandler(
      deps({
        ferrets: {
          list: async () => [{ id: 'f1', name: 'alpha', state: 'running' }],
          waitingRestarts: async () => [],
          ...(rosterComplete === undefined ? {} : { rosterComplete }),
        },
      }),
    )(call({ tokenClass: 'owner' }));
    const view = JSON.parse(String(response.body)) as { ferrets: unknown };
    expect(view.ferrets).toEqual({ known: false, why });
  }
});
