import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { fakeMcp } from '@ferretry/plugin-mcp/contract/testing';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import daemon from '../../daemon/index.ts';
import { kiroHarness } from '../../daemon/harness.ts';
import { HarnessConfigSchema, KIRO_CONFIG } from '../../contract/index.ts';

const SESSION = 'kiro-session-0001';
const at = (second: number) => `2026-12-17T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(3), kind: 'usage', inputTokens: 5, outputTokens: 2 },
];

/** `runs: false` is an ACP runner that does not run the ferret asked about (a pane ferret): it answers as it does for any stranger. */
function fakeAcp(options: { session?: string | undefined; runs?: boolean } = {}) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const sent: { ferret: string; text: string }[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send(ferret, text) {
      if (options.runs === false) return 'unavailable';
      sent.push({ ferret, text });
      return 'handed';
    },
    async session() {
      return 'session' in options ? options.session : SESSION;
    },
    async records(_ferret, limit) {
      return options.runs === false ? [] : RECORDS.slice(-limit);
    },
    draft: () => (options.runs === false ? undefined : { id: 'f1:1', text: 'wri' }),
  };
  return { api, trusted, environment, sent };
}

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

/** The Runtimes half as Kiro reads it: the published list, each runtime carrying the channel Runtimes resolved for it. */
function fakeRuntimes(options: {
  channels?: Record<string, 'typed' | 'protocol'>;
  catalogFails?: boolean;
  asked?: 'default' | 'typed' | 'protocol';
}) {
  if (options.channels === undefined && options.catalogFails !== true) return undefined;
  return {
    catalog: async () => {
      if (options.catalogFails === true) throw new Error('the catalog is not readable');
      return Object.entries(options.channels ?? {}).map(([name, resolved]) => ({
        name,
        harness: 'kiro',
        channel: { asked: options.asked ?? 'protocol', resolved, replies: { control: 'line', line: 'x' } },
      }));
    },
  } as unknown as RuntimesApi;
}

/** `binary: null` searches: the program is on PATH, or ONLY in `~/.local/bin` (`local`, never on the daemon PATH), or `nowhere`. */
const LOCAL_KIRO = '/home/owner/.local/bin/kiro-cli';

async function fixture(
  options: {
    binary?: string | null;
    refusal?: string;
    local?: boolean;
    nowhere?: boolean;
    /** A file that still says the old `acp: true` line: it is dropped on read, never obeyed. */
    staleAcpLine?: boolean;
    /** What the runtimes catalog says each runtime's channel resolved to; `undefined` is no Runtimes half at all. */
    channels?: Record<string, 'typed' | 'protocol'>;
    /** The runtimes catalog read fails. */
    catalogFails?: boolean;
    asked?: 'default' | 'typed' | 'protocol';
    trustWorkspace?: boolean;
    /** The runner the ferret's record names: `acp` for a ferret created on the ACP route, else a pane (`tmux`). Independent of the runtime's channel. */
    route?: 'acp' | 'tmux';
    /** Whether the ACP runner runs this ferret at all (a pane ferret is not one of its). */
    acpRuns?: boolean;
    noAcp?: boolean;
    noMcp?: boolean;
    session?: string | undefined;
    permissionMode?: 'auto' | 'skip';
  } = {},
) {
  const acp = fakeAcp({
    ...('session' in options ? { session: options.session } : {}),
    ...(options.acpRuns === undefined ? {} : { runs: options.acpRuns }),
  });
  const calls: { program: string; args: readonly string[]; env: unknown }[] = [];
  // The half is captured as it is built, so a test can call what it contributes through a hook (`mcp.harness-trust`).
  const taken: { half?: { hooks?: Record<string, unknown> } } = {};
  const capturing = {
    ...daemon,
    build: (ctx: never) => {
      const half = (daemon.build as (ctx: never) => unknown)(ctx);
      taken.half = half as never;
      return half;
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [harnessOwner, capturing],
    clock: fixedClock('2026-12-02T08:00:00Z'),
    uses: {
      logins: { launchRefusal: async () => options.refusal },
      acp: options.noAcp === true ? undefined : acp.api,
      runtimes: fakeRuntimes(options),
      mcp: options.noMcp ? undefined : fakeMcp(),
    },
    ...(options.binary === null && options.local !== true && options.nowhere !== true
      ? { executables: [FAKE_KIRO], searchPath: dirname(FAKE_KIRO) }
      : {}),
    ...(options.local === true ? { executables: [LOCAL_KIRO] } : {}),
    config: {
      'harness-kiro.yaml': {
        ...(options.binary === null ? {} : { binary: options.binary ?? FAKE_KIRO }),
        ...(options.staleAcpLine === true ? { acp: true } : {}),
        ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
        ...(options.trustWorkspace === undefined ? {} : { trustWorkspace: options.trustWorkspace }),
      },
    },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env });
      // The machine facts the install-folder search reads, fixed so the test does not depend on this machine.
      if (program === 'uname') return { exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' };
      if (program === 'printenv') return { exitCode: 1, signal: null, stdout: '', stderr: '' };
      if (program === LOCAL_KIRO) return { exitCode: 0, signal: null, stdout: 'kiro-cli 3.8.1\n', stderr: '' };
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
  const runner = new FakeRunner();
  // A ferret's launch follows the runner its record names, so a test names it here, apart from the live `acp` setting.
  if (options.route === 'acp') Object.defineProperty(runner, 'key', { value: 'acp' });
  /** What Kiro answers MCP's `mcp.harness-trust` hook, read live. */
  const trustSources = () => {
    type Source = { id: string; item: { trustsWorkspace(harness: string): boolean } };
    const answer = taken.half?.hooks?.['mcp.harness-trust'] as (() => Source[]) | undefined;
    return answer === undefined ? [] : answer();
  };
  return { host, probe, harness, spec, calls, acp, runner, trustSources };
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
  test('it discovers the binary by its version line and accepts the API-key login only', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    expect(f.harness.runtime?.binary).toBe(FAKE_KIRO);
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    await f.host.stop();
  });
  test('it offers NO package-manager install: the npm package named kiro-cli is a squatter', async () => {
    const f = await fixture();
    expect(f.harness.runtime?.install).toBeUndefined();
    await f.host.stop();
  });
  test('setup can install it: the descriptor carries the pinned installer, and it reports installed or not', async () => {
    const f = await fixture();
    expect(await f.harness.runtime?.models('any')).toEqual({
      choices: [{ id: 'auto', label: 'Auto' }],
      default: 'auto',
    });
    expect(f.harness.runtime?.installer?.command).toContain('3.8.1');
    const installed = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false }),
      () => undefined,
      () => undefined,
      async () => ({ installed: true, binary: '/b' }),
    );
    expect(await installed.runtime?.installer?.run()).toMatchObject({ installed: true });
    const refused = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false }),
      () => undefined,
      () => undefined,
      async () => ({ installed: false, sentence: 'nope' }),
    );
    expect(await refused.runtime?.installer?.run()).toMatchObject({ installed: false });
    await f.host.stop();
  });
  test('an MCP server that still names a Vault secret is refused; one bound to a launch variable is written as that variable only', async () => {
    const f = await fixture();
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow('names a Vault secret');
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${FY_MCPENV_0A1B2C3D_TOKEN}' } } },
      ],
    });
    const file = f.host.rootText('agent-homes', 'f1/settings/mcp.json') ?? '';
    expect(file).toContain('${FY_MCPENV_0A1B2C3D_TOKEN}');
    expect(file).not.toContain('secret:');
    await f.host.stop();
  });
  test('the home file holds exactly the catalog MCP hands the launch, with the tools server beside it, and a Vault reference refuses the launch', async () => {
    const f = await fixture();
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'mcp', name: 'aws', config: { command: 'aws-mcp' } },
        { kind: 'mcp', name: 'docs', config: { type: 'http', url: 'https://docs.example.test/mcp' } },
        // The tools server the harness lane adds: the catalog neither adds nor removes it.
        { kind: 'mcp', name: 'ferretry', config: { command: 'fy', args: ['mcp', 'serve'] } },
      ],
    });
    expect(JSON.parse(f.host.rootText('agent-homes', 'f1/settings/mcp.json') ?? 'null')).toMatchObject({
      mcpServers: {
        aws: { command: 'aws-mcp', args: [] },
        docs: { url: 'https://docs.example.test/mcp' },
        ferretry: { command: 'fy', args: ['mcp', 'serve'] },
      },
    });
    const written = JSON.parse(f.host.rootText('agent-homes', 'f1/settings/mcp.json') ?? 'null');
    // Nothing else: no repository server that nobody approved, and no other name.
    expect(Object.keys(written.mcpServers ?? written.mcp.servers)).toEqual(['aws', 'docs', 'ferretry']);
    // The catalog never copies a Vault reference into the file: the launch is refused rather than written partly.
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow('MCP server names a Vault secret');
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
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const f = await fixture({ binary: null, local: true });
    expect(await f.harness.discover()).toEqual({ found: true, binary: LOCAL_KIRO, version: '3.8.1' });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('found nowhere is "not installed", never a throw', async () => {
    const f = await fixture({ binary: null, nowhere: true });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    expect(f.calls.map(call => call.program)).not.toContain('which');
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
    expect(run.command).not.toContain('--trust-workspace');
    await f.host.stop();
  });
  test('auto mode never trusts the workspace, so a fresh clone cannot run its own hooks unasked; the owner switch does', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    expect((await launched(f, 'start')).run.command).not.toContain('--trust-workspace');
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto', trustWorkspace: true });
    const trusted = (await launched(f, 'start')).run.command;
    expect(trusted).toContain('--trust-workspace');
    expect(trusted).not.toContain('--trust-all-tools');
    await f.host.stop();
  });
  test('it answers MCP’s harness-trust hook with whether a chat launch trusts the workspace, from the live setting', async () => {
    const f = await fixture();
    const [source] = f.trustSources();
    expect(source?.id).toBe('kiro');
    expect(source?.item.trustsWorkspace('kiro')).toBe(false);
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, trustWorkspace: true });
    expect(source?.item.trustsWorkspace('kiro')).toBe(true);
    expect(source?.item.trustsWorkspace('codex')).toBe(false);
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
      login: 'key',
      folder: '/work',
      by: 'owner',
    } as const;
    expect((await f.probe.decide({ ...input, fast: true })).reason).toContain('fast mode');
    expect(await f.probe.decide(input)).toEqual({ allow: true });
    expect(await f.probe.decide({ ...input, harness: 'codex', fast: true })).toEqual({ allow: true });
    await f.host.stop();
  });
  test('without a captured conversation store it answers empty, not a guess, and delivery goes through Conversation', async () => {
    const f = await fixture({ acpRuns: false });
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect(await f.harness.conversations.list()).toEqual([]);
    expect((await f.harness.deliver(f.spec.ferret, {} as never, { id: 'm1', text: 'hi' })).status).toBe('refused');
    await f.host.stop();
  });
  test('loosening the binary, the permission mode or workspace trust is held; tightening is not', () => {
    const config = (over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean; binary?: string }) => ({
      permissionMode: 'skip' as const,
      trustWorkspace: false,
      ...over,
    });
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'auto' }), config({ permissionMode: 'skip' }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'skip' }), config({ permissionMode: 'auto' }))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ trustWorkspace: true }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ trustWorkspace: true }), config({}))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ binary: '/other' }))).toHaveLength(1);
  });
});

describe('Kiro over ACP (opt-in; fixtures only — no Kiro is installed where this was built)', () => {
  test('by default it is a pane with no ACP block, and its transcript, usage and stop answer as before', async () => {
    const f = await fixture({ acpRuns: false });
    const { run } = await launched(f, 'start');
    expect(run.acp).toBeUndefined();
    expect(f.harness.runner).toBeUndefined();
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    // A follow of a ferret the ACP runner does not run yields nothing, and ends when its reader stops.
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    for await (const _ of f.harness.transcript.follow(f.spec.ferret, abort.signal))
      throw new Error('nothing to follow');
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect('inject' in f.harness).toBe(false);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    expect(f.acp.trusted).toEqual([]);
    await f.host.stop();
  });
  test('on the ACP runner a start runs `kiro-cli acp` on the ACP runner with its own model and effort options', async () => {
    const f = await fixture({ route: 'acp' });
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.command.at(-1)).toBe('acp');
    expect(run.command).not.toContain('chat');
    expect(run.command).not.toContain('--trust-all-tools');
    expect(run.screenReader).toBeUndefined();
    expect(run.acp).toEqual({
      mcpServers: [],
      resume: 'session/load',
      permissions: 'allow-once',
      config: { model: 'auto', effortLevel: 'high' },
    });
    expect(f.acp.trusted).toEqual([FAKE_KIRO]);
    expect(f.acp.environment).toContain('KIRO_HOME');
    expect(f.acp.environment).toContain('KIRO_DISABLE_TELEMETRY');
    expect(answer.ok && answer.value.harnessConversation).toBe(SESSION);
    // Kiro reads its engine from its settings, which the private home carries.
    expect(JSON.parse(f.host.rootText('agent-homes', 'f1/settings/cli.json') ?? 'null')).toMatchObject({
      'acp.agentEngine': 'v3',
    });
    await f.host.stop();
  });
  test('a start with neither model nor effort sets no option; auto asks a person; a resume keeps its session', async () => {
    const f = await fixture({ route: 'acp', permissionMode: 'auto', session: undefined });
    const { model: _model, ...rest } = f.spec;
    f.spec = rest as typeof f.spec;
    const started = await launched(f, 'start');
    expect(started.run.acp?.config).toBeUndefined();
    expect(started.run.acp?.permissions).toBe('ask');
    expect(started.answer.ok && started.answer.value.harnessConversation).toBeUndefined();
    const resumed = await launched(f, 'resume', 'kiro-session-0002');
    expect(resumed.answer.ok && resumed.answer.value.harnessConversation).toBe('kiro-session-0002');
    await f.host.stop();
  });
  test('a model only, and the refusals: no runner, a bad effort, a bad model, a bad session, no program', async () => {
    const f = await fixture({ route: 'acp' });
    const modelOnly = await launched(f, 'start');
    expect(modelOnly.run.acp?.config).toEqual({ model: 'auto' });
    const start = (patch: object) =>
      f.harness.start({ ...f.spec, ...patch } as typeof f.spec, f.runner, emptyChildEnvironment());
    await expect(start({ effort: 'extreme' })).rejects.toThrow('effort levels');
    await expect(start({ model: '--bad' })).rejects.toThrow('plain id');
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '--bad')).rejects.toThrow(
      'valid session ID',
    );
    const none = await fixture({ route: 'acp', noAcp: true });
    await expect(none.harness.start(none.spec, none.runner, emptyChildEnvironment())).rejects.toThrow(
      'ACP runner is not available',
    );
    const missing = await fixture({ route: 'acp', binary: '/nonexistent/kiro-cli' });
    expect(await missing.harness.start(missing.spec, missing.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    await f.host.stop();
    await none.host.stop();
    await missing.host.stop();
  });
  test('the transcript, usage, a message and a stop come from the ACP session', async () => {
    const f = await fixture({ route: 'acp' });
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.role)).toEqual(['user', 'assistant']);
    expect(await f.harness.transcript.find(f.spec.ferret, entries[1]?.id ?? '')).toEqual(entries[1]);
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const entry of f.harness.transcript.follow(f.spec.ferret, abort.signal)) {
      seen.push(entry.id);
      if (seen.length === 2) abort.abort();
    }
    expect(seen).toHaveLength(2);
    expect(await f.harness.usage.turns(f.spec.ferret)).toMatchObject([{ inputTokens: 5, outputTokens: 2 }]);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toEqual({
      id: 'f1:1',
      text: 'wri',
    });
    expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    await f.host.stop();
  });
  test('each ferret follows the runner its record names, not the live setting', async () => {
    // Turned ON after a pane ferret started: it relaunches as the pane it is, and the ACP runner has nothing of it.
    const pane = await fixture({ acpRuns: false });
    const paneRun = (await launched(pane, 'start')).run;
    expect(paneRun.acp).toBeUndefined();
    expect(paneRun.command).toContain('chat');
    expect(paneRun.screenReader).toBeDefined();
    expect(await pane.harness.transcript.read(pane.spec.ferret)).toEqual([]);
    expect(await pane.harness.replyDraft?.(pane.spec.ferret, new AbortController().signal)).toBeUndefined();
    // Turned OFF after an ACP ferret started: it stays an ACP ferret and its conversation still reads.
    const ferret = await fixture({ route: 'acp' });
    const ferretRun = (await launched(ferret, 'resume', 'kiro-session-0002')).run;
    expect(ferretRun.command.at(-1)).toBe('acp');
    expect(ferretRun.acp?.resume).toBe('session/load');
    expect((await ferret.harness.transcript.read(ferret.spec.ferret)).map(entry => entry.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(ferret.harness.runner).toBeUndefined();
    // Ferrets decides how a message is sent by whether the harness HAS an `inject`: none is offered, so a default pane ferret's
    // sends are base's, and Stop is named for every ferret (never from the setting), so an ACP ferret keeps it with the setting off.
    for (const f of [pane, ferret]) {
      expect('inject' in f.harness).toBe(false);
      expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    }
    await pane.host.stop();
    await ferret.host.stop();
  });
  test('without the ACP runner a ferret has no draft', async () => {
    const f = await fixture({ route: 'acp', noAcp: true });
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    await f.host.stop();
  });
});

describe('the command the harness builds, run against the strict fake Kiro (no network, no sign-in)', () => {
  async function runFake(
    env: Record<string, string>,
    over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean } = {},
  ) {
    const f = await fixture();
    if (over.permissionMode !== undefined || over.trustWorkspace !== undefined)
      f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, ...over });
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
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=yes model=auto effort= resume=');
  });
  test('the owner’s trust switch reaches the fake as the workspace flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { trustWorkspace: true });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=yes trust_all=yes model=auto effort= resume=');
  });
  test('auto mode reaches the fake without the trust-all flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { permissionMode: 'auto' });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=no model=auto effort= resume=');
  });
});

describe('Kiro’s start decision: a Kiro API-key login, or one plain sentence', () => {
  const ask = (login: string | undefined) =>
    ({
      ferret: sampleLaunchSpec().ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
      login,
    }) as const;
  test('no login is refused in one sentence and nothing is started to print "Not logged in"', async () => {
    const f = await fixture();
    const answer = await f.probe.decide(ask(undefined));
    expect(answer.allow).toBe(false);
    expect(answer.reason).toBe(
      'Kiro needs a Kiro API key: choose a Kiro API-key login for it (Kiro’s own browser sign-in is not used)',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('a login Kiro cannot spend is refused with Logins’ own sentence; one it can is allowed', async () => {
    const refused = await fixture({ refusal: 'Login key cannot be spent by kiro' });
    expect(await refused.probe.decide(ask('key'))).toMatchObject({
      allow: false,
      reason: 'Login key cannot be spent by kiro',
    });
    await refused.host.stop();
    const allowed = await fixture();
    expect(await allowed.probe.decide(ask('key'))).toEqual({ allow: true });
    await allowed.host.stop();
  });
  test('without a Logins half at all it is refused the same way, and another harness is nobody’s business', async () => {
    const host = await testHost({ plugins: [harnessOwner, daemon], clock: fixedClock('2026-12-02T08:00:00Z') });
    const probe = host.provided(Probe);
    expect((await probe.decide(ask('key'))).allow).toBe(false);
    expect(await probe.decide({ ...ask(undefined), harness: 'claude-code' })).toEqual({ allow: true });
    await host.stop();
  });
});

describe('Kiro picks its runner from the runtime’s channel (docs/reply-streaming.md)', () => {
  test('it declares what was measured: Kiro 3.11.1 streams over ACP and has a pane to fall back to', async () => {
    const f = await fixture();
    expect(f.harness.facts.protocol).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      evidence: expect.stringContaining('3.11.1'),
    });
    await f.host.stop();
  });
  test('a runtime whose channel resolved to protocol gets the ACP runner, one that resolved to typed gets the pane', async () => {
    const f = await fixture({ channels: { live: 'protocol', normal: 'typed' } });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    await f.host.stop();
  });
  test('no answer means the pane: no runtime, an unknown runtime, no Runtimes half, a failed read, no ACP runner', async () => {
    const f = await fixture({ channels: { live: 'protocol' } });
    expect(await f.harness.runnerFor?.(undefined)).toBeUndefined();
    expect(await f.harness.runnerFor?.('other')).toBeUndefined();
    const alone = await fixture();
    expect(await alone.harness.runnerFor?.('live')).toBeUndefined();
    const broken = await fixture({ catalogFails: true });
    await expect(broken.harness.runnerFor?.('live')).rejects.toThrow('not readable');
    const noAcp = await fixture({ channels: { live: 'protocol' }, noAcp: true });
    expect(await noAcp.harness.runnerFor?.('live')).toBeUndefined();
    for (const x of [f, alone, broken, noAcp]) await x.host.stop();
  });
  test('an `acp:` line in harness-kiro.yaml is dropped on read, and turns nothing on', async () => {
    const f = await fixture({ staleAcpLine: true, channels: { normal: 'typed' } });
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    expect((await launched(f, 'start')).run.acp).toBeUndefined();
    expect(HarnessConfigSchema.parse({ acp: true, permissionMode: 'auto' })).toEqual({
      permissionMode: 'auto',
      trustWorkspace: false,
    });
    expect(() => HarnessConfigSchema.parse({ nonsense: true })).toThrow();
    await f.host.stop();
  });
  test('a ferret created on ACP keeps its runner after the runtime says typed', async () => {
    const channels: Record<string, 'typed' | 'protocol'> = { live: 'protocol' };
    const f = await fixture({ channels, route: 'acp' });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    channels.live = 'typed';
    expect(await f.harness.runnerFor?.('live')).toBeUndefined();
    // Its launch reads the runner its record names, never the runtime again.
    const started = await launched(f, 'start');
    expect(started.run.command.at(-1)).toBe('acp');
    expect(started.run.acp?.resume).toBe('session/load');
    const resumed = await launched(f, 'resume', 'kiro-session-0002');
    expect(resumed.run.command.at(-1)).toBe('acp');
    await f.host.stop();
  });
});

test('a default runtime keeps the untrusted pane; trusted defaults follow the resolved channel', async () => {
  for (const trustWorkspace of [false, true]) {
    const f = await fixture({ channels: { live: 'protocol', normal: 'typed' }, asked: 'default', trustWorkspace });
    expect(await f.harness.runnerFor?.('live')).toBe(trustWorkspace ? 'acp' : undefined);
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    await f.host.stop();
  }
});
test('an explicitly requested protocol may use ACP with workspace trust off', async () => {
  const f = await fixture({ channels: { live: 'protocol' }, asked: 'protocol', trustWorkspace: false });
  expect(await f.harness.runnerFor?.('live')).toBe('acp');
  await f.host.stop();
});

test('MCP disabled refuses Kiro on both routes before the runner starts', async () => {
  for (const route of ['acp', 'tmux'] as const) {
    const f = await fixture({ route, noMcp: true });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow('enable the MCP plugin');
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'session')).rejects.toThrow(
      'enable the MCP plugin',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  }
});

test('a harness without the gate availability port fails closed', async () => {
  const f = await fixture();
  const bare = kiroHarness(
    f.probe.kernel(),
    () => ({ permissionMode: 'skip', trustWorkspace: false }),
    () => undefined,
    () => undefined,
  );
  await expect(bare.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow('enable the MCP plugin');
  expect(f.runner.starts).toBe(0);
  await f.host.stop();
});

test('missing MCP refuses Kiro in the resume preflight before a live runner is released', async () => {
  const f = await fixture({ noMcp: true });
  const before = f.runner.starts;
  const live = f.runner.adoptable(f.spec.ferret);
  const answer = await f.probe.decide({
    ferret: f.spec.ferret,
    name: 'Fern',
    role: 'lead',
    harness: 'kiro',
    folder: '/work',
    login: 'key',
    by: 'resume',
  });
  expect(await f.runner.alive(live, f.spec.ferret)).toBe(true);
  expect(answer.allow).toBe(false);
  expect(answer.reason).toContain('leave Simple mode');
  expect(f.runner.starts).toBe(before);
  await f.host.stop();
});
