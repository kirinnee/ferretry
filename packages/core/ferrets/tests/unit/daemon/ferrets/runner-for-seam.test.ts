/**
 * `Harness.runnerFor`, MOUNTED: a new ferret's record is stamped with the runner its harness picks for the runtime it is
 * created on; a harness without it keeps the static `runner`; a bad answer stamps `tmux` and the history says why; and a
 * relaunch reads the record, never the harness's answer again.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import { AUTO_RESUME_JOB } from '../../../../daemon/modules/auto-resume.ts';
import {
  AutoResumeDecide,
  FerretFiles,
  FerretHistoryFiles,
  type FerretId,
  RUNTIME_START_KEY,
  RuntimeStart,
  Runners,
  type RunnerKey,
  type Harness,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import { fakeLogins, fakeRuntimeStartAnswer, host, portConsumer } from './route-fixture.ts';

const acpPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'acp',
      title: 'ACP runner (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'acp' }] },
    }),
    { build: () => ({ hooks: { 'runners:acp': runner } }) },
  );

const runtimes = () =>
  implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'runtimes (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: AutoResumeDecide }, { hook: RuntimeStart, key: RUNTIME_START_KEY }] },
    }),
    {
      build: () => ({
        hooks: {
          'runtime.start:runtimes': fakeRuntimeStartAnswer,
          'auto-resume.decide': async () => ({ allow: true }),
        },
      }),
    },
  );

const acpRunner = () => {
  const runner = new FakeRunner();
  Object.defineProperty(runner, 'key', { value: 'acp' });
  return runner;
};

async function boot(extra: { readonly runner?: RunnerKey; readonly runnerFor?: Harness['runnerFor'] }) {
  const harness = Object.assign(new FakeHarness(), extra);
  const acp = acpRunner();
  const tmux = new FakeRunner();
  const h = await host([], {
    harness,
    runner: tmux,
    plugins: [runtimes(), acpPlugin(acp), fakeLogins(), portConsumer('warden')],
  });
  return { h, acp, tmux };
}

const start = async (h: TestHost, name: string): Promise<FerretId> => {
  const answer = await h.request('POST', '/v1/ferrets', {
    body: { name, folder: `/work/${name}`, runtime: 'claude-work' },
    headers: { 'x-fy-request-id': randomUUID() },
  });
  expect(answer.status).toBe(201);
  return answer.json<{ id: FerretId }>().id;
};

const recorded = (h: TestHost, id: FerretId): { runner?: string } =>
  JSON.parse(h.state('ferrets').raw(FerretFiles, id) ?? '{}');

const events = (h: TestHost, id: FerretId) =>
  (h.state('ferrets').raw(FerretHistoryFiles, id) ?? '')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as { type: string; data: Record<string, unknown> });

async function runPass(h: TestHost): Promise<void> {
  let done = false;
  const pass = h.runJob(AUTO_RESUME_JOB).finally(() => {
    done = true;
  });
  for (let step = 0; step < 120 && !done; step += 1) {
    await h.clock.advance(1_000);
    for (let turn = 0; turn < 40; turn += 1) {
      await h.clock.advance(0);
      await new Promise(resolve => setImmediate(resolve));
    }
    await h.settle();
  }
  await pass;
  await h.settle();
}

describe('a harness that picks its runner per runtime', () => {
  test('its answer is stamped, and it was asked with the runtime the ferret is created on', async () => {
    const asked: (string | undefined)[] = [];
    const { h, acp } = await boot({
      runnerFor: async (runtime: string | undefined): Promise<RunnerKey> => {
        asked.push(runtime);
        return 'acp';
      },
    });
    const id = await start(h, 'picked');
    expect(recorded(h, id).runner).toBe('acp');
    expect(acp.starts).toBe(1);
    expect(asked).toEqual(['claude-work']);
    expect(events(h, id).some(event => event.type === 'session.runner_fallback')).toBe(false);
    await h.stop();
  });

  test('a relaunch reads the record: runnerFor is never asked again', async () => {
    let calls = 0;
    const { h, acp } = await boot({
      runnerFor: async (): Promise<RunnerKey> => {
        calls += 1;
        return 'acp';
      },
    });
    const id = await start(h, 'kept');
    await h.settle();
    const launches = acp.starts;
    acp.reboot();
    const again = await h.restart();
    await runPass(again);
    expect(calls).toBe(1);
    expect(recorded(again, id).runner).toBe('acp');
    expect(acp.starts).toBe(launches + 1);
    await h.stop();
  });

  test('a harness without it keeps its static runner', async () => {
    const { h, acp } = await boot({ runner: 'acp' });
    const id = await start(h, 'static');
    expect(recorded(h, id).runner).toBe('acp');
    expect(acp.starts).toBe(1);
    await h.stop();
  });

  test('a harness with neither is tmux', async () => {
    const { h, acp, tmux } = await boot({});
    const id = await start(h, 'plain');
    expect(recorded(h, id).runner).toBe('tmux');
    expect(tmux.starts).toBe(1);
    expect(acp.starts).toBe(0);
    await h.stop();
  });

  test('a throw stamps tmux, starts anyway, and the history says why', async () => {
    const { h, tmux } = await boot({
      runnerFor: async () => {
        throw new Error('the answer must not leak');
      },
    });
    const id = await start(h, 'thrown');
    expect(recorded(h, id).runner).toBe('tmux');
    expect(tmux.starts).toBe(1);
    const why = events(h, id).find(event => event.type === 'session.runner_fallback');
    expect(String(why?.data.reason)).toContain('could not choose');
    expect(JSON.stringify(why)).not.toContain('must not leak');
    await h.stop();
  });

  test('an unknown key stamps tmux and the history says so', async () => {
    const { h, tmux } = await boot({ runnerFor: async () => 'docker' as unknown as RunnerKey });
    const id = await start(h, 'unknown');
    expect(recorded(h, id).runner).toBe('tmux');
    expect(tmux.starts).toBe(1);
    expect(String(events(h, id).find(e => e.type === 'session.runner_fallback')?.data.reason)).toContain(
      'unknown runner',
    );
    await h.stop();
  });
});
