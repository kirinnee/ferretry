import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { RUNTIME_START_KEY, RuntimeStart, type RuntimeStartSource } from '../../../../contract/index.ts';
import type { RuntimeModelCatalog } from '../../../../contract/view/runtime-control.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import { fakeLogins, host } from './route-fixture.ts';

/**
 * `POST /v1/ferrets` (which `fy new`, the app's New Ferret, packs and a lead ferret all use) refuses a model the runtime's
 * login provider does not serve: 409 `unservable_model` in a plain sentence, nothing written or launched. Fake values only.
 */

const MINIMAX: RuntimeModelCatalog = {
  harness: 'claude-code',
  source: 'wrapper-inventory',
  choices: [
    { value: 'MiniMax-M4', label: 'MiniMax M4', isDefault: true },
    { value: 'MiniMax-M3', label: 'MiniMax M3' },
    { value: 'MiniMax-M3.1-Flash-Preview[1m]', label: 'MiniMax M3.1 Flash' },
  ],
} as RuntimeModelCatalog;

const source: RuntimeStartSource = {
  login: async () => ({ ok: true }),
  resolve: async runtime =>
    runtime === 'claude-minimax'
      ? { ok: true, harness: 'claude-code', login: 'claude-minimax' }
      : { ok: false, sentence: `there is no runtime named ${runtime}` },
  catalog: async runtime => (runtime === 'claude-minimax' ? MINIMAX : undefined),
};

const runtimesPlugin = implementDaemon(
  definePlugin({
    id: 'runtimes',
    title: 'Runtimes (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
  }),
  { build: () => ({ hooks: { 'runtime.start:runtimes': source } }) },
);

let sequence = 0;
const start = async (h: Awaited<ReturnType<typeof boot>>, model: string) => {
  sequence += 1;
  return await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': `model-refusal-${sequence}` },
    body: { folder: '/work/a', runtime: 'claude-minimax', model },
  });
};
const boot = async (runner = new FakeRunner()) =>
  await host([], { harness: new FakeHarness(), runner, plugins: [runtimesPlugin, fakeLogins()] });

describe('POST /v1/ferrets with a model the runtime does not serve', () => {
  test('answers 409 unservable_model in the plain sentence, and launches nothing', async () => {
    const runner = new FakeRunner();
    const h = await boot(runner);

    const refused = await start(h, 'glm-5.3');

    expect(refused.status).toBe(409);
    expect(refused.json<{ code: string }>().code).toBe('unservable_model');
    expect(refused.json<{ error: string }>().error).toBe(
      'runtime claude-minimax does not serve glm-5.3. It serves: MiniMax-M4, MiniMax-M3, MiniMax-M3.1-Flash-Preview[1m]. Pick one of those, or leave the model out to use its default.',
    );
    expect((await h.request('GET', '/v1/ferrets')).json<unknown[]>()).toEqual([]);
    expect(runner.starts).toBe(0);
  });

  test('starts on a model it serves', async () => {
    const h = await boot();
    expect((await start(h, 'MiniMax-M3')).status).toBe(201);
  });
});
