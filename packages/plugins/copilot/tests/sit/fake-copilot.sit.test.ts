import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import { Harnesses, StartDecide, type Harness, type RunSpec } from '@ferretry/core-ferrets/contract';
import { FakeRunner, sampleLaunchSpec, emptyChildEnvironment } from '@ferretry/core-ferrets/contract/testing';
import daemon from '../../daemon/index.ts';

const FAKE = join(import.meta.dir, 'bin', 'copilot');
const Probe = definePort<{ harness(): Harness }>('copilot-sit-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  {
    build: ctx => ({
      provides: { probe: { harness: () => ctx.hooks.providers(Harnesses).get('copilot') as Harness } },
    }),
  },
);

/** Runs the command the harness built, for real, against the fake CLI — with the ferret's virtual home pointed at a temp dir. */
async function execute(command: readonly string[], virtualHome: string, realHome: string) {
  const [program, ...args] = command.map(part => part.replaceAll(virtualHome, realHome));
  const child = Bun.spawn([program as string, ...args], {
    cwd: realHome,
    env: {
      PATH: process.env.PATH ?? '',
      GH_TOKEN: 'host-token-must-be-unset',
      COPILOT_GITHUB_TOKEN: 'vault-resolved-token',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { code, stderr };
}

test('the command the harness builds is accepted by a strict fake copilot, which writes events the reader turns into a transcript and usage', async () => {
  const real = await mkdtemp(join(tmpdir(), 'copilot-sit-'));
  try {
    const host = await testHost({
      plugins: [owner, daemon],
      clock: fixedClock('2026-11-28T09:00:00Z'),
      uses: {
        logins: {
          environmentTemplates: async () => [],
          modelSources: async () => ({}) as never,
          launchRefusal: async () => undefined,
        },
      },
      config: { 'harness-copilot.yaml': { binary: FAKE } },
      spawn: (program, args) => {
        const out = Bun.spawnSync([program, ...args]);
        return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
      },
    });
    const harness = host.provided(Probe).harness();
    const spec = {
      ...sampleLaunchSpec('copilot'),
      home: await harness.homeFor(sampleLaunchSpec().ferret),
      model: 'claude-sonnet-5.5',
      effort: 'high',
    };
    expect(await harness.discover()).toMatchObject({ found: true, binary: FAKE, version: '1.0.114' });

    const runner = new FakeRunner();
    let run: RunSpec | undefined;
    const start = runner.start.bind(runner);
    runner.start = async given => {
      run = given;
      return start(given);
    };
    const started = await harness.start(spec, runner, emptyChildEnvironment());
    if (!started.ok || run === undefined) throw new Error('start was refused');
    const session = started.value.harnessConversation as string;

    const first = await execute(run.command, spec.home, real);
    expect(first.stderr).toBe('');
    expect(first.code).toBe(0);
    const text = await readFile(join(real, 'session-state', session, 'events.jsonl'), 'utf8');
    host.putRoot('agent-homes', `${spec.ferret}/session-state/${session}/events.jsonl`, text);

    expect((await harness.transcript.read(spec.ferret)).map(entry => entry.text)).toEqual([
      'say ok',
      'ok model=claude-sonnet-5.5 effort=high yolo=yes',
    ]);
    expect(await harness.usage.turns(spec.ferret)).toMatchObject([
      { model: 'claude-sonnet-5.5', inputTokens: 100, outputTokens: 3 },
    ]);
    expect(await harness.hasConversation?.(spec, session)).toBe(true);

    let resumed: RunSpec | undefined;
    const resume = runner.resume.bind(runner);
    runner.resume = async given => {
      resumed = given;
      return resume(given);
    };
    expect((await harness.resume(spec, runner, emptyChildEnvironment(), session)).ok).toBe(true);
    expect((await execute(resumed?.command ?? [], spec.home, real)).code).toBe(0);
    await host.stop();
  } finally {
    await rm(real, { recursive: true, force: true });
  }
});
