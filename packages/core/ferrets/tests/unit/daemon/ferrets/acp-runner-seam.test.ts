/**
 * THE ACP RUNNER SEAM, MOUNTED: a harness that names `runner: 'acp'` has its ferrets started, watched, stopped and settled
 * through the `acp` runner by their RECORD, with no `tmux` runner on the host at all. Before the seam every Ferrets site asked
 * for `runners:tmux` by a literal, so a ferret of any other runner could not even start.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import {
  AutoResumeDecide,
  FerretFiles,
  FerretHistoryFiles,
  type FerretId,
  RUNTIME_START_KEY,
  RuntimeStart,
  Runners,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import { AUTO_RESUME_JOB } from '../../../../daemon/modules/auto-resume.ts';
import { fakeLogins, fakeRuntimeStartAnswer, host, portConsumer } from './route-fixture.ts';

const CUT = 'the daemon restarted while this turn was running; it was not finished';

/** The `acp` runner's stand-in: a fake runner under its key, which proves a restart cut a turn off when told to. */
class AcpFake extends FakeRunner {
  cut: string | undefined;
  async interruption(): Promise<string | undefined> {
    return this.cut;
  }
}

const acpRunner = () => {
  const runner = new AcpFake();
  Object.defineProperty(runner, 'key', { value: 'acp' });
  return runner;
};

const acpPlugin = (runner: AcpFake) =>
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

/** Runtimes' two answers this needs: the runtime's login on a start, and the yes that lets a boot pass resume. */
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

async function boot(runner: AcpFake) {
  const harness = Object.assign(new FakeHarness(), { runner: 'acp' as const });
  return await host([], { harness, plugins: [runtimes(), acpPlugin(runner), fakeLogins(), portConsumer('warden')] });
}

const start = async (h: TestHost, name: string): Promise<FerretId> => {
  const answer = await h.request('POST', '/v1/ferrets', {
    body: { name, folder: `/work/${name}`, runtime: 'claude-work' },
    headers: { 'x-fy-request-id': randomUUID() },
  });
  expect(answer.status).toBe(201);
  return answer.json<{ id: FerretId }>().id;
};

const events = (h: TestHost, id: FerretId): readonly { type: string; data: Record<string, unknown> }[] =>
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

describe('a harness that names the acp runner', () => {
  test('starts through it with no tmux runner on the host, and the record names the runner', async () => {
    const runner = acpRunner();
    const h = await boot(runner);
    const id = await start(h, 'acp-one');
    expect(runner.starts).toBe(1);
    expect(JSON.parse(h.state('ferrets').raw(FerretFiles, id) ?? '{}')).toMatchObject({ runner: 'acp' });
    await h.stop();
  });

  test("a restart that cut a turn off is journalled with the runner's sentence, and the ferret is resumed", async () => {
    const runner = acpRunner();
    let h = await boot(runner);
    const id = await start(h, 'acp-two');
    await h.settle();
    const launches = runner.starts;
    // The daemon restarts: every agent child died with it, so the runner proves the ferret gone and says why.
    runner.cut = CUT;
    runner.reboot();
    h = await h.restart();
    await runPass(h);
    const exited = events(h, id).find(event => event.type === 'session.exited');
    expect(exited?.data.reason).toBe(CUT);
    expect(runner.starts).toBe(launches + 1);
    await h.stop();
  });

  test('a restart that cut nothing off keeps the generic reason', async () => {
    const runner = acpRunner();
    let h = await boot(runner);
    const id = await start(h, 'acp-three');
    await h.settle();
    runner.reboot();
    h = await h.restart();
    await runPass(h);
    const exited = events(h, id).find(event => event.type === 'session.exited');
    expect(typeof exited?.data.reason).toBe('string');
    expect(exited?.data.reason).not.toBe(CUT);
    await h.stop();
  });
});
