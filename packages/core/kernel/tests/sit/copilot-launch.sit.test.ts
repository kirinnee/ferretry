import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildEnvironmentPort, definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  Harnesses,
  Logins,
  StartDecide,
  type LoginKind,
  type Harness,
  type RunSpec,
} from '../../../ferrets/contract/index.ts';
import { FakeRunner, sampleLaunchSpec } from '../../../ferrets/contract/testing/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';
import { VaultPort } from '../../../vault/contract/index.ts';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { FakeGate } from '../../../gate/contract/testing/index.ts';
import { LoginsPort } from '../../../../plugins/logins/contract/index.ts';

// Cross-package halves are loaded by the production registry, as in the kernel integration suites.
const dependencies = ['vault', 'logins', 'copilot'].map(id => {
  const half = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (half === undefined) throw new Error(`No registered ${id} daemon`);
  return half;
});

const SYNTHETIC_TOKEN = 'copilot-SYNTHETIC-vault-canary-2716';
const FAKE = join(import.meta.dir, '../../../../plugins/copilot/tests/sit/bin/copilot');
const Probe = definePort<{ harness(): Harness; kind(): LoginKind }>('copilot-sit-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }, { hook: Logins }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: {
          harness: () => ctx.hooks.providers(Harnesses).get('copilot') as Harness,
          kind: () => ctx.hooks.providers(Logins).get('api-key') as LoginKind,
        },
      },
    }),
  },
);

/** Only the runner opens the real Vault's single-use handle, immediately before exec, as the kernel does. */
async function execute(
  run: RunSpec,
  virtualHome: string,
  realHome: string,
  host: Awaited<ReturnType<typeof testHost>>,
) {
  const [program, ...args] = run.command.map(part => part.replaceAll(virtualHome, realHome));
  const env = host.provided(ChildEnvironmentPort).open(run.env);
  if (env === undefined) throw new Error('Vault handle absent or spent');
  const child = Bun.spawn([program as string, ...args], {
    cwd: realHome,
    env: { PATH: process.env.PATH ?? '', GH_TOKEN: 'host-token-must-be-unset', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { code, stderr };
}

/** Scan only this synthetic native home, including database bytes, never any host credential folder. */
async function assertNoNativeToken(folder: string): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) await assertNoNativeToken(path);
    else expect((await readFile(path)).includes(Buffer.from(SYNTHETIC_TOKEN))).toBe(false);
  }
}

test('real Logins and Vault deliver the token only to the fake CLI; its documented filter protects shell/MCP children and native storage', async () => {
  const real = await mkdtemp(join(tmpdir(), 'copilot-sit-'));
  const host = await testHost({
    plugins: [owner, ...dependencies],
    fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
    clock: fixedClock('2026-11-28T09:00:00Z'),
    config: {
      'harness-copilot.yaml': { binary: FAKE },
      logins: {
        token: {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
        },
      },
    },
    spawn: (program, args) => {
      const out = Bun.spawnSync([program, ...args], { env: { PATH: process.env.PATH ?? '', HOME: real } });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
  });
  try {
    const harness = host.provided(Probe).harness();
    const vault = host.provided(VaultPort);
    await vault.put('COPILOT_GITHUB_TOKEN' as never, SYNTHETIC_TOKEN);
    const loginEnv = await host.provided(Probe).kind().env('token', 'copilot');
    expect(await host.provided(LoginsPort).launchRefusal('token', 'copilot')).toBeUndefined();
    const environment = async () => {
      const resolved = await vault.childEnvironment(sampleLaunchSpec().ferret, loginEnv);
      if (!resolved.ok) throw new Error('the synthetic token was not resolved');
      expect(JSON.stringify(resolved.value)).not.toContain(SYNTHETIC_TOKEN);
      return resolved.value;
    };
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
    const started = await harness.start(spec, runner, await environment());
    if (!started.ok || run === undefined) throw new Error('start was refused');
    const session = started.value.harnessConversation as string;
    // One argument names both credentials, comma-separated: judge its members, not its whole text.
    const hidden = run.command.find(word => word.startsWith('--secret-env-vars='));
    expect(hidden?.slice('--secret-env-vars='.length).split(',')).toEqual([
      'COPILOT_GITHUB_TOKEN',
      'COPILOT_PROVIDER_API_KEY',
    ]);
    for (const name of ['copilot-instructions.md', 'mcp-config.json']) {
      await writeFile(join(real, name), host.rootText('agent-homes', `${spec.ferret}/${name}`) ?? '');
    }
    const first = await execute(run, spec.home, real, host);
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
    expect((await harness.resume(spec, runner, await environment(), session)).ok).toBe(true);
    if (resumed === undefined) throw new Error('resume was not built');
    expect((await execute(resumed, spec.home, real, host)).code).toBe(0);
    for (const child of ['shell', 'mcp']) {
      const env = await readFile(join(real, `${child}-child.env`), 'utf8');
      expect(env).not.toContain('COPILOT_GITHUB_TOKEN=');
      expect(env).not.toContain(SYNTHETIC_TOKEN);
    }
    await assertNoNativeToken(real);
    expect(await vault.has('COPILOT_GITHUB_TOKEN' as never)).toBe(true);
    await vault.remove('COPILOT_GITHUB_TOKEN' as never);
    expect(await vault.childEnvironment(spec.ferret, loginEnv)).toEqual({
      ok: false,
      error: { unknown: ['COPILOT_GITHUB_TOKEN'] },
    });
  } finally {
    await host.stop();
    await rm(real, { recursive: true, force: true });
  }
});
