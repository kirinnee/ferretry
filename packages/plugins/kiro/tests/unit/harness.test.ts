import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePort, type KernelPorts } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type StartDecideInput,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import {
  FakeRunner,
  sampleLaunchSpec,
  emptyChildEnvironment,
  harnessConformance,
} from '@ferretry/core-ferrets/contract/testing';
import daemon from '../../daemon/index.ts';
import { kiroHarness } from '../../daemon/harness.ts';
import { KIRO_CONFIG } from '../../contract/index.ts';

const FAKE_KIRO = new URL('../sit/bin/kiro-cli', import.meta.url).pathname;
const CANARY = 'kiro-SYNTHETIC-vault-canary-0001';

const Probe = definePort<{
  harness(): Harness;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
  kernel(): KernelPorts;
}>('harness-probe');
const harnessOwner = implementDaemon(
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
    build(ctx) {
      return {
        provides: {
          probe: {
            harness() {
              const harness = ctx.hooks.providers(Harnesses).get('kiro');
              if (harness === undefined) throw new Error('Kiro is not registered');
              return harness;
            },
            decide: input => ctx.hooks.decide(StartDecide, input),
            kernel: () => ctx.kernel,
          },
        },
      };
    },
  },
);

async function fixture(options: { binary?: string | null } = {}) {
  const calls: { program: string; args: readonly string[]; env: unknown }[] = [];
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    clock: fixedClock('2026-12-02T08:00:00Z'),
    config: { 'harness-kiro.yaml': options.binary === null ? {} : { binary: options.binary ?? FAKE_KIRO } },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env });
      if (program === 'which')
        return options.binary === null
          ? { exitCode: 0, signal: null, stdout: `${FAKE_KIRO}\n`, stderr: '' }
          : { exitCode: 1, signal: null, stdout: '', stderr: '' };
      const ran = spawnSync(program, [...args], { encoding: 'utf8' });
      // The real spawn port throws when the program does not exist; so does this stand-in.
      if (ran.error !== undefined) throw ran.error;
      return { exitCode: ran.status ?? 1, signal: null, stdout: ran.stdout, stderr: ran.stderr };
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const { login: _none, ...base } = sampleLaunchSpec('kiro');
  const spec = { ...base, home: await harness.homeFor(sampleLaunchSpec().ferret), model: 'auto' };
  return { host, probe, harness, spec, calls, runner: new FakeRunner() };
}

harnessConformance('registered Kiro', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

async function launched(f: Awaited<ReturnType<typeof fixture>>, how: 'start' | 'resume', conversation = 'c-1') {
  let run: RunSpec | undefined;
  const wrap = (method: 'start' | 'resume') => {
    const original = f.runner[method].bind(f.runner) as (spec: RunSpec, ...rest: string[]) => Promise<never>;
    f.runner[method] = (async (spec: RunSpec, ...rest: string[]) => {
      run = spec;
      return original(spec, ...rest);
    }) as never;
  };
  wrap('start');
  wrap('resume');
  const answer =
    how === 'start'
      ? await f.harness.start(f.spec, f.runner, emptyChildEnvironment())
      : await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), conversation);
  if (!answer.ok || run === undefined) throw new Error('launch did not run');
  return { answer, run };
}

describe('Kiro on the harness kit', () => {
  test('it discovers the binary by its version line and accepts no login kind until the API-key sign-in lands', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual([]);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    expect(f.harness.runtime?.binary).toBe(FAKE_KIRO);
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    await f.host.stop();
  });
  test('it offers NO package-manager install: the npm package named kiro-cli is a squatter', async () => {
    const f = await fixture();
    expect(f.harness.runtime?.install).toBeUndefined();
    expect(f.harness.update).toBeDefined();
    await f.host.stop();
  });
  test('it offers no model list, and update reports the install it was handed, installed or not', async () => {
    const f = await fixture();
    expect(await f.harness.runtime?.models('any')).toEqual({ choices: [] });
    const installed = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip' }),
      async () => ({ installed: true, binary: '/b' }),
    );
    expect(await installed.update?.()).toMatchObject({ updated: true, version: '3.8.1' });
    const refused = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip' }),
      async () => ({ installed: false, sentence: 'nope' }),
    );
    expect(await refused.update?.()).toEqual({ updated: false, sentence: 'nope' });
    await f.host.stop();
  });
  test('a program that is not Kiro (a placeholder that prints another line) is not found', async () => {
    const f = await fixture({ binary: '/bin/echo' });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    await f.host.stop();
  });
  test('a configured binary that no longer exists is "not installed", a start is unavailable and nothing runs', async () => {
    const f = await fixture({ binary: '/nonexistent/kiro-cli' });
    expect(await f.harness.discover()).toEqual({
      found: false,
      reason: expect.stringContaining('Install the Kiro CLI'),
    });
    expect(await f.harness.runtime?.detect()).toMatchObject({ found: false });
    expect(await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('with no configured binary it is found on the PATH by name', async () => {
    const f = await fixture({ binary: null });
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    expect(f.harness.runtime?.binary).toBe('kiro-cli');
    await f.host.stop();
  });
  test('a ferret id that is not plain, an unsupported MCP server and a sign-in file are refused', async () => {
    const f = await fixture();
    await expect(f.harness.homeFor('../escape' as never)).rejects.toThrow('plain ferret ID');
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'bad', config: { command: 'bun', args: [1] } }],
      }),
    ).rejects.toThrow('unsupported MCP command');
    await expect(
      f.harness.prepareHome({ ...f.spec, parts: [{ kind: 'mcp', name: 'bad', config: 'text' }] }),
    ).rejects.toThrow('unsupported MCP server');
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow(
      'takes no sign-in file',
    );
    await f.host.stop();
  });
  test('prepareHome writes steering, MCP and quiet settings under KIRO_HOME, and nothing outside the ferret’s own home', async () => {
    const f = await fixture();
    const plan = await f.harness.prepareHome({
      ...f.spec,
      instructions: [{ id: 'base', text: 'Be brief.' } as never],
      parts: [
        { kind: 'instruction', id: 'test', text: 'Finish the task.' },
        { kind: 'mcp', name: 'local', config: { command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } } },
        {
          kind: 'mcp',
          name: 'remote',
          config: { type: 'http', url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } },
        },
      ],
    });
    const steering = f.host.rootText('agent-homes', 'f1/steering/AGENTS.md') ?? '';
    expect(steering).toContain('Be brief.');
    expect(steering).toContain('Finish the task.');
    const mcp = JSON.parse(f.host.rootText('agent-homes', 'f1/settings/mcp.json') ?? 'null');
    expect(mcp.mcpServers.local).toEqual({ command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } });
    expect(mcp.mcpServers.remote).toEqual({ url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } });
    const settings = JSON.parse(f.host.rootText('agent-homes', 'f1/settings/cli.json') ?? 'null');
    expect(settings).toEqual({
      'app.disableAutoupdates': true,
      'chat.greeting.enabled': false,
      'chat.enableNotifications': false,
    });
    expect(plan.files.every(file => file.startsWith(f.spec.home))).toBe(true);
    expect(plan.args).toEqual([]);
    await f.host.stop();
  });
  test('a start skips approvals, names the model, relocates every Kiro path into the ferret home and records no conversation', async () => {
    const f = await fixture();
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.harness).toBe('kiro');
    expect(run.command.slice(run.command.indexOf(FAKE_KIRO))).toEqual([
      FAKE_KIRO,
      'chat',
      '--trust-workspace',
      '--trust-all-tools',
      '--model',
      'auto',
      '--effort',
      'high',
    ]);
    for (const name of ['KIRO_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'HOME', 'TMPDIR'])
      expect(run.command.some(part => part.startsWith(`${name}=${f.spec.home}`))).toBe(true);
    expect(run.command).not.toContain('--cloud');
    expect(answer.ok && answer.value.harnessConversation).toBeUndefined();
    await f.host.stop();
  });
  test('a resume names the recorded session; auto permission mode keeps Kiro’s approvals', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    const { run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(run.command.join(' ')).toContain('--resume-id c0ffee00-0000-4000-8000-000000000002');
    expect(run.command).not.toContain('--trust-all-tools');
    await f.host.stop();
  });
  test('a resume id that could read as a flag is refused before anything runs', async () => {
    const f = await fixture();
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '--cloud')).rejects.toThrow(
      'valid session ID',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('fast mode is refused before anything launches; other harnesses are untouched', async () => {
    const f = await fixture();
    const input = {
      ferret: f.spec.ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
    } as const;
    expect((await f.probe.decide({ ...input, fast: true })).reason).toContain('fast mode');
    expect(await f.probe.decide(input)).toEqual({ allow: true });
    expect(await f.probe.decide({ ...input, harness: 'codex', fast: true })).toEqual({ allow: true });
    await f.host.stop();
  });
  test('without a captured conversation store it answers empty, not a guess, and delivery goes through Conversation', async () => {
    const f = await fixture();
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect(await f.harness.conversations.list()).toEqual([]);
    expect((await f.harness.deliver(f.spec.ferret, {} as never, { id: 'm1', text: 'hi' })).status).toBe('refused');
    await f.host.stop();
  });
  test('loosening the binary or the permission mode is held; tightening is not', () => {
    expect(KIRO_CONFIG.loosens({ permissionMode: 'auto' }, { permissionMode: 'skip' })).toHaveLength(1);
    expect(KIRO_CONFIG.loosens({ permissionMode: 'skip' }, { permissionMode: 'auto' })).toHaveLength(0);
    expect(KIRO_CONFIG.loosens({ permissionMode: 'skip' }, { permissionMode: 'skip', binary: '/other' })).toHaveLength(
      1,
    );
  });
});

describe('the command the harness builds, run against the strict fake Kiro (no network, no sign-in)', () => {
  async function runFake(env: Record<string, string>, over: { permissionMode?: 'auto' | 'skip' } = {}) {
    const f = await fixture();
    if (over.permissionMode !== undefined)
      f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: over.permissionMode });
    const { run } = await launched(f, 'start');
    // The test host's homes are virtual; the fake runs for real, so the same command is pointed at a private temp folder.
    const home = mkdtempSync(join(tmpdir(), 'kiro-fake-'));
    for (const dir of ['home', 'tmp']) mkdirSync(join(home, dir), { recursive: true });
    const [program, ...args] = run.command.map(part => part.replaceAll(f.spec.home, home));
    const ran = spawnSync(program as string, args, {
      encoding: 'utf8',
      cwd: home,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env, KIRO_DATA_DIR: '/host/leak', CODEX_HOME: '/host/leak' },
    });
    await f.host.stop();
    return { ran, home, done: () => rmSync(home, { recursive: true, force: true }) };
  }
  test('signed out, it shows the login question and exits non-zero, having written only inside the ferret home', async () => {
    const { ran, home, done } = await runFake({});
    expect(ran.status).toBe(4);
    expect(ran.stdout).toContain('You are not logged in');
    expect(await Bun.file(`${home}/xdg-data/kiro-cli/data.sqlite3`).exists()).toBe(true);
    done();
  });
  test('with the synthetic key it runs, sees the host pointers unset, and the flags map as documented', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY });
    done();
    expect(ran.stderr).toBe('');
    expect(ran.status).toBe(0);
    expect(ran.stdout.trim()).toBe('trust_workspace=yes trust_all=yes model=auto effort= resume=');
  });
  test('auto mode reaches the fake without the trust-all flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { permissionMode: 'auto' });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=yes trust_all=no model=auto effort= resume=');
  });
});
