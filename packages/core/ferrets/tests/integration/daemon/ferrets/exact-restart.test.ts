import { expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import {
  AGENT_ORIGIN,
  FerretStateFile,
  FerretsPort,
  RUNTIME_START_KEY,
  RuntimeStart,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../../../contract/testing/index.ts';
import { fakeLogins, fakeRuntimeStartAnswer, host, portConsumer } from '../../../unit/daemon/ferrets/route-fixture.ts';

test('a same-runtime move carries the optional exact guard through the core composition to the resume queue', async () => {
  const runtimes = implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'Runtime fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
    }),
    { build: () => ({ hooks: { 'runtime.start:runtimes': fakeRuntimeStartAnswer } }) },
  );
  const harness = new FakeHarness();
  const runner = new FakeRunner();
  const h = await host([], {
    harness,
    runner,
    spawn: async () => ({ exitCode: 0, signal: null, stdout: 'PID PPID ELAPSED ARGS\n', stderr: '' }),
    plugins: [runtimes, fakeLogins(), portConsumer('warden')],
  });
  try {
    const started = await h.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'exact-restart' },
      body: { folder: '/work/lead', name: 'lead', runtime: 'claude-a', model: 'model-x', effort: 'high', fast: false },
    });
    expect(started.status).toBe(201);
    const id = ferretId(started.json<{ id: string }>().id);
    await h.settle();
    const state = h.state('ferrets');
    state.plant(
      FerretStateFile,
      state.raw(FerretStateFile, id)!.replace('"status":"running"', '"status":"awaiting_user"'),
      id,
    );
    const port = h.provided(FerretsPort, 'warden');
    const launches = harness.launched.length;
    let checks = 0;
    const refused = await port.move!(id, 'claude-a', {
      origin: AGENT_ORIGIN,
      expectedAgent: 'claude-a',
      require: {
        exactSettings: true,
        stillAllowed: async () => {
          checks += 1;
          return false;
        },
      },
    });
    expect(refused.ok).toBe(false);
    expect(checks).toBe(1);
    expect(harness.launched).toHaveLength(launches);
    expect((await port.get(id))?.state).toBe('working');

    const ordinary = await port.move!(id, 'claude-a', { origin: AGENT_ORIGIN });
    expect(ordinary.ok).toBe(true);
    expect(harness.launched).toHaveLength(launches + 1);
  } finally {
    await h.stop();
  }
});
