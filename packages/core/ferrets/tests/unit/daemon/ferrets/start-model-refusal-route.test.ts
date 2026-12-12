import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import {
  RUNTIME_START_DEADLINE_MS,
  RUNTIME_START_KEY,
  RuntimeStart,
  type RuntimeStartSource,
} from '../../../../contract/index.ts';
import type { RuntimeModelCatalog } from '../../../../contract/view/runtime-control.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import { fakeLogins, host } from './route-fixture.ts';
import { deadlineOn } from '../../../../daemon/lib/ferrets/model-refusal.ts';

/**
 * `POST /v1/ferrets` (which `fy new`, the app's New Ferret, packs and a lead ferret all use) refuses a model the runtime's
 * login provider does not serve: 409 `unservable_model` in a plain sentence, nothing written or launched. Fake values only.
 */

const MINIMAX: RuntimeModelCatalog = {
  harness: 'claude-code',
  source: 'wrapper-inventory',
  catalog: { id: 'minimax', label: 'MiniMax', customIds: false },
  choices: [
    { value: 'MiniMax-M4', label: 'MiniMax M4', isDefault: true },
    { value: 'MiniMax-M3', label: 'MiniMax M3' },
    { value: 'MiniMax-M3.1-Flash-Preview[1m]', label: 'MiniMax M3.1 Flash' },
  ],
} as RuntimeModelCatalog;

/** A login made by hand (no preset, so no login catalogue): it names no models, and its list is suggestions at most. */
const BYHAND: RuntimeModelCatalog = {
  harness: 'claude-code',
  source: 'wrapper-inventory',
  choices: [],
} as RuntimeModelCatalog;
const BYHAND_WITH_PROFILE_MODEL: RuntimeModelCatalog = {
  harness: 'claude-code',
  source: 'wrapper-inventory',
  choices: [{ value: 'my-model', label: 'My model', isDefault: true }],
} as RuntimeModelCatalog;
const CATALOGS: Record<string, RuntimeModelCatalog | undefined> = {
  'claude-minimax': MINIMAX,
  byhand: BYHAND,
  'byhand-profile': BYHAND_WITH_PROFILE_MODEL,
};

const source: RuntimeStartSource = {
  login: async () => ({ ok: true }),
  resolve: async runtime =>
    runtime in CATALOGS
      ? { ok: true, harness: 'claude-code', login: runtime }
      : { ok: false, sentence: `there is no runtime named ${runtime}` },
  catalog: async runtime => CATALOGS[runtime],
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
const start = async (h: Awaited<ReturnType<typeof boot>>, model: string, runtime = 'claude-minimax') => {
  sequence += 1;
  return await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': `model-refusal-${sequence}` },
    body: { folder: '/work/a', runtime, model },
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

  test('a runtime whose login has no catalogue (made by hand) starts with any named model', async () => {
    const h = await boot();
    expect((await start(h, 'my-model', 'byhand')).status).toBe(201);
    expect((await start(h, 'claude-opus-5-5', 'byhand')).status).toBe(201);
  });

  test('a runtime with no login catalogue but a profile model starts a model outside that set', async () => {
    const h = await boot();
    expect((await start(h, 'something-else', 'byhand-profile')).status).toBe(201);
  });
});

describe('the answer deadline', () => {
  /** A clock the test owns: the timer fires only when the test says so, and what it was asked for is on record. */
  const clock = () => {
    const timers: { delayMs: number; fire: () => void; cancelled: boolean }[] = [];
    const after = (delayMs: number, fire: () => void) => {
      const timer = { delayMs, fire, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    };
    return { timers, after };
  };

  test('an answer that has not settled when the timer fires is dropped for the late value', async () => {
    const { timers, after } = clock();
    const never = new Promise<string>(() => {});
    const answer = deadlineOn(after)(never, 'late');
    expect(timers).toHaveLength(1);
    expect(timers[0]?.delayMs).toBe(RUNTIME_START_DEADLINE_MS);
    timers[0]?.fire();
    expect(await answer).toBe('late');
    expect(timers[0]?.cancelled).toBe(true);
  });

  test('an answer that settles first is kept and the timer is cancelled', async () => {
    const { timers, after } = clock();
    expect(await deadlineOn(after)(Promise.resolve('answer'), 'late')).toBe('answer');
    expect(timers[0]?.cancelled).toBe(true);
  });
});
