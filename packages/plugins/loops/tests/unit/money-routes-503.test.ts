/** A loops database that cannot answer (busy, slow, a file of another version) is a 503 with its reason, never a bare 500 (MUST 3, point 10). */
import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { moneyRecoveryRoutes } from '../../daemon/money-recovery-routes.ts';
import { moneyRoutes } from '../../daemon/money-routes.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';

const call = (body: unknown = {}): CallContext =>
  ({
    actor: 'device:phone',
    credential: { tokenClass: 'device', deviceId: 'phone' },
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: () => true,
    request: {
      text: async () => JSON.stringify(body),
      headers: new Map(),
      query: new Map(),
      method: 'POST',
      path: '/x',
    },
    params: new Map([
      ['task', 'F12'],
      ['key', 'unknown:blind:F12:1'],
    ]),
  }) as unknown as CallContext;

const busy = new LoopsStoreError({ kind: 'busy' });
const newer = new LoopsStoreError({
  kind: 'damaged',
  damage: { reason: 'schema', sentence: NEWER_FILE_WORDS },
} as never);

const controls = (error: unknown) => ({
  snapshot: async () => {
    throw error;
  },
  allow: async () => {
    throw error;
  },
  detach: async () => {
    throw error;
  },
});

test('GET money and POST money/allow answer 503 with the reason when the loops database is busy', async () => {
  const routes = moneyRoutes(controls(busy));
  await expect(routes['GET /v1/rounds/:task/money'](call())).rejects.toMatchObject({
    status: 503,
    code: 'unavailable',
  });
  await expect(
    routes['POST /v1/rounds/:task/money/allow'](call({ generation: 1, version: 1, amountUsd: 5 })),
  ).rejects.toMatchObject({ status: 503, code: 'unavailable' });
});

test('a file of another version says its own sentence, not "busy"', async () => {
  const routes = moneyRoutes(controls(newer));
  await expect(routes['GET /v1/rounds/:task/money'](call())).rejects.toMatchObject({
    status: 503,
    message: NEWER_FILE_WORDS,
  });
});

test('the recovery read answers 503 too, and a defect that is not the database stays what it is', async () => {
  const routes = moneyRecoveryRoutes({
    read: async () => {
      throw busy;
    },
  } as never);
  const key = Object.keys(routes)[0] as keyof typeof routes;
  await expect(routes[key](call())).rejects.toMatchObject({ status: 503 });
  const defect = moneyRoutes(controls(new TypeError('a defect')));
  await expect(defect['GET /v1/rounds/:task/money'](call())).rejects.toBeInstanceOf(TypeError);
});
