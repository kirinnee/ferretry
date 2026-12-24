/**
 * A COMPUTER restart, with the money door of a loop's run answering "unknown" at the busiest moment: the members are up, every
 * terminal is gone, the daemon starts, the door passes twice, and the SAME ferret comes back with ONE launch (no second ferret, nothing
 * left for the round to count as missed). A run stopped for money while Ferretry was away is refused for good and never launched.
 */
import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import {
  AutoResumeDecide,
  FerretHistoryFiles,
  type FerretId,
  FerretsPort,
  type FerretSummary,
  LoopStart,
  PERSON_ORIGIN,
  RUNTIME_START_KEY,
  RuntimeStart,
  type LoopStartAnswer,
} from '../../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../../contract/testing/index.ts';
import { AUTO_RESUME_JOB } from '../../../../../daemon/modules/auto-resume.ts';
import {
  fakeLogins,
  fakeRuntimeStartAnswer,
  host,
  portConsumer,
} from '../../../../unit/daemon/ferrets/route-fixture.ts';

const RUN = { task: 'F12', generation: 1 };

/** Runtimes: says yes to its own questions. */
const runtimes = implementDaemon(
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
        'auto-resume.decide': async () => ({ allow: true }) as never,
      },
    }),
  },
);

/** Loops: the money door of the run. `onResume(n)` answers the n-th resume. */
const fakeLoops = (onResume: (n: number) => LoopStartAnswer) => {
  const resumes: number[] = [];
  const plugin = implementDaemon(
    definePlugin({
      id: 'loops',
      title: 'Loops (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { ferrets: FerretsPort },
      hooks: { takes: [{ hook: LoopStart, key: 'loops' }] },
    }),
    {
      build: () => ({
        hooks: {
          'loop.start:loops': {
            admit: async (input: { by: 'start' | 'resume' }): Promise<LoopStartAnswer> => {
              if (input.by === 'start') return { allow: true };
              resumes.push(resumes.length + 1);
              return onResume(resumes.length);
            },
          },
        } as never,
      }),
    },
  );
  return { plugin, resumes };
};

const passing: LoopStartAnswer = {
  allow: false,
  sentence: 'Loops could not check this run’s money. Try again when Loops is available.',
  refusal: { kind: 'unknown', passes: true },
};
const final: LoopStartAnswer = {
  allow: false,
  sentence: 'This run has ended.',
  refusal: { kind: 'needs-yes', scope: 'run' },
};

async function advance(h: TestHost, by: number): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Bun.sleep(1);
  await h.settle();
  await h.clock.advance(by);
  for (let turn = 0; turn < 40; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(1);
  }
  await h.settle();
}

async function runPass(h: TestHost): Promise<void> {
  let done = false;
  const pass = h.runJob(AUTO_RESUME_JOB).finally(() => {
    done = true;
  });
  for (let step = 0; step < 60 && !done; step += 1) await advance(h, 4_000);
  await pass;
  await h.settle();
}

const types = (h: TestHost, id: FerretId): string[] =>
  (h.state('ferrets').raw(FerretHistoryFiles, id) ?? '')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => (JSON.parse(line) as { type: string }).type);

async function world(onResume: (n: number) => LoopStartAnswer) {
  const loops = fakeLoops(onResume);
  const runner = new FakeRunner();
  let h = await host([], {
    harness: new FakeHarness(),
    runner,
    plugins: [runtimes, loops.plugin, fakeLogins(), portConsumer('warden')],
  });
  const started = await h
    .provided(FerretsPort, 'loops')
    .start({ folder: '/work/builder', runtime: 'claude-work', by: 'loop', name: 'builder' } as never, PERSON_ORIGIN, {
      loopRun: RUN,
      requestId: 'F12:1:builder',
    } as never);
  if (!started.ok) throw new Error(JSON.stringify(started));
  const id = (started as { value: FerretId }).value;
  const launches = runner.starts;
  await h.settle();
  runner.reboot();
  h = await h.restart();
  return { h, runner, id, launches, loops };
}

const view = async (h: TestHost, id: FerretId) => (await h.request('GET', `/v1/ferrets/${id}`)).json<FerretSummary>();

describe('a computer restart and the money door of a loop run', () => {
  test('the door passes twice, then yes: the same ferret comes back with one launch', async () => {
    const w = await world(n => (n <= 2 ? passing : { allow: true }));
    await runPass(w.h);
    expect(w.loops.resumes.length).toBe(3);
    expect(w.runner.starts).toBe(w.launches + 1);
    expect((await view(w.h, w.id)).state).not.toBe('stopped');
    expect(types(w.h, w.id)).toContain('session.auto_resumed');
    expect(types(w.h, w.id)).not.toContain('session.auto_resume_skipped');
    await w.h.stop();
  });

  test('a run stopped for money while Ferretry was away: refused for good, asked once, never launched', async () => {
    const w = await world(() => final);
    await runPass(w.h);
    expect(w.loops.resumes.length).toBe(1);
    expect(w.runner.starts).toBe(w.launches);
    expect(types(w.h, w.id)).toContain('session.auto_resume_skipped');
    await w.h.stop();
  });

  test('a member written down as ended (a polite stop over its end) is not brought back by the same boot, even when the door says yes', async () => {
    let open = false;
    const w = await world(() => (open ? { allow: true } : passing));
    const pass = w.h.runJob(AUTO_RESUME_JOB);
    // Let the pass settle the vanished terminal and ask the door once: the member waits in the pass.
    for (let step = 0; step < 6 && w.loops.resumes.length === 0; step += 1) await advance(w.h, 4_000);
    expect(w.loops.resumes.length).toBeGreaterThan(0);
    // The look of Loops calls the grace over and writes the end down.
    expect((await w.h.request('POST', `/v1/ferrets/${w.id}/stop`)).status).toBe(200);
    open = true;
    for (let step = 0; step < 20; step += 1) await advance(w.h, 4_000);
    await pass;
    await w.h.settle();
    expect(w.runner.starts).toBe(w.launches);
    expect((await view(w.h, w.id)).state).toBe('stopped');
    await w.h.stop();
  });
});
