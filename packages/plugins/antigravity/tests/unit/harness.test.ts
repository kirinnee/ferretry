import { AntigravitySignInFlow } from '../../daemon/lib/sign-in.ts';
import { antigravitySignInRoutes } from '../../daemon/lib/sign-in-routes.ts';
import { antigravityUsageRoutes } from '../../daemon/lib/usage-routes.ts';
import { describe, expect, test } from 'bun:test';
import { dirname } from 'node:path';
import { definePort, type KernelPorts, type SpawnOptions } from '@ferretry/kernel/contract';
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
import type { AcpApi, AcpRecord, AcpSendOutcome } from '@ferretry/plugin-acp/contract';
import daemon from '../../daemon/index.ts';
import { ANTIGRAVITY_NOT_SIGNED_IN, ANTIGRAVITY_SIGNED_OUT, antigravityHarness } from '../../daemon/harness.ts';
import manifest from '../../manifest.ts';
import { ANTIGRAVITY_CONFIG, ANTIGRAVITY_TOKEN_FILE, HarnessConfigSchema } from '../../contract/index.ts';
import { isolatedEnvironment } from '../../daemon/lib/environment.ts';
import { ANTIGRAVITY_MEMBER, ANTIGRAVITY_VERSION } from '../../daemon/lib/release.ts';

const SESSION = 'c0ffee00-0000-4000-8000-000000000001';
const at = (second: number) => `2026-12-17T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'tool', id: 't1', title: 'Read a.txt', tool: 'read', status: 'pending', input: '{"p":"a"}' },
  { v: 1, at: at(3), kind: 'tool-update', id: 't1', status: 'completed', output: 'contents' },
  { v: 1, at: at(4), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(5), kind: 'usage', inputTokens: 11, outputTokens: 7 },
];

/** `runs: false` is an ACP runner that does not run the ferret asked about (a pane ferret): it answers as it does for any stranger. */
function fakeAcp(options: { send?: AcpSendOutcome; session?: string | undefined; runs?: boolean } = {}) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const sent: { ferret: string; text: string }[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send(ferret, text) {
      if (options.runs === false) return 'unavailable';
      sent.push({ ferret, text });
      return options.send ?? 'handed';
    },
    async session() {
      return 'session' in options ? options.session : SESSION;
    },
    async records(_ferret, limit) {
      return options.runs === false ? [] : RECORDS.slice(-limit);
    },
    written: async () => undefined,
    recordFile: async (ferret: string) => `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
    draft: () => (options.runs === false ? undefined : { id: 'f1:1', text: 'wri' }),
  };
  return { api, trusted, environment, sent };
}

const FAKE_AGY = new URL('../fixtures/bin/agy', import.meta.url).pathname;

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
              const harness = ctx.hooks.providers(Harnesses).get('antigravity');
              if (harness === undefined) throw new Error('Antigravity is not registered');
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

/** `binary: null` searches: the program is on PATH, or ONLY in `~/.local/bin` (`local`, never on the daemon PATH), or `nowhere`. */
const LOCAL_AGY = '/home/owner/.local/bin/agy';

async function fixture(
  options: {
    binary?: string | null;
    local?: boolean;
    nowhere?: boolean;
    noAcp?: boolean;
    /** What Runtimes answers from its cached channel view; a full catalog read must never run here. */
    runtimes?: { channel(id: string): Promise<'default' | 'typed' | 'protocol' | undefined>; get?(): never };
    acp?: Parameters<typeof fakeAcp>[0];
    /** The runner the ferret's record names: `acp` for a ferret created on the ACP route, else a pane (`tmux`). */
    route?: 'acp' | 'tmux';
    /** An ACP ferret whose private home holds no agy token. */
    signedOut?: boolean;
    signInVersion?: boolean;
    /** The applied Live replies plugin switch (`streaming` in the kernel inventory). Default: on. */
    liveReplies?: boolean;
    /** What `<agy> usage --json` prints, or nothing: with none the program answers with a failure. */
    usageText?: string;
  } = {},
) {
  const acp = fakeAcp(options.acp);
  const calls: { program: string; args: readonly string[]; env: unknown }[] = [];
  const starts: { program: string; options: SpawnOptions | undefined }[] = [];
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    clock: fixedClock('2026-11-28T08:00:00Z'),
    pluginInventory: () => [{ id: 'streaming', version: '5.0.0', core: false, on: options.liveReplies ?? true }],
    uses: { acp: options.noAcp === true ? undefined : acp.api, runtimes: options.runtimes as never },
    ...(options.binary === null && options.local !== true && options.nowhere !== true
      ? { executables: [FAKE_AGY], searchPath: dirname(FAKE_AGY) }
      : {}),
    ...(options.local === true ? { executables: [LOCAL_AGY] } : {}),
    config: {
      'harness-antigravity.yaml': {
        ...(options.binary === null ? {} : { binary: options.binary ?? FAKE_AGY }),
      },
    },
    start(program, args, spawnOptions) {
      starts.push({ program, options: spawnOptions });
      // agy's own `usage` command: it answers at once, with the text the case names, or fails.
      if (args[0] === 'usage')
        return {
          pid: 12346,
          stdout: new ReadableStream({
            start: controller => {
              if (options.usageText !== undefined) controller.enqueue(new TextEncoder().encode(options.usageText));
              controller.close();
            },
          }),
          stderr: new ReadableStream({ start: controller => controller.close() }),
          write: () => undefined,
          kill: () => undefined,
          exited: Promise.resolve(options.usageText === undefined ? 1 : 0),
          pipes: [],
          closePipes: () => undefined,
        };
      return {
        pid: 12345,
        stdout: new ReadableStream({ start: controller => controller.close() }),
        stderr: new ReadableStream({ start: controller => controller.close() }),
        write: () => undefined,
        kill: () => undefined,
        exited: new Promise(() => undefined),
        pipes: [],
        closePipes: () => undefined,
      };
    },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env });
      // The machine facts the install-folder search reads, fixed so the test does not depend on this machine.
      if (program === 'uname') return { exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' };
      if (program === 'printenv') return { exitCode: 1, signal: null, stdout: '', stderr: '' };
      // The fake agy's own `--version` line (fixtures/bin/agy), which discovery parses: the program on disk is never run.
      // The sign-in flow's case names the newer line it needs.
      if (program === FAKE_AGY && args[0] === '--version')
        return {
          exitCode: 0,
          signal: null,
          stdout: `agy ${options.signInVersion === true ? '1.5.32' : '1.5.7'}\n`,
          stderr: '',
        };
      if (program === LOCAL_AGY) return { exitCode: 0, signal: null, stdout: 'agy 1.5.7\n', stderr: '' };
      // The real spawn port throws when the program does not exist (a configured path that is gone); so does this stand-in.
      throw new Error(`spawn ${program} ENOENT`);
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const { login: _none, ...base } = sampleLaunchSpec('antigravity');
  const spec = { ...base, home: await harness.homeFor(sampleLaunchSpec().ferret), model: 'gemini-3.8-flash' };
  const runner = new FakeRunner();
  // A ferret's launch follows the runner its record names, so a test names it here.
  if (options.route === 'acp') {
    Object.defineProperty(runner, 'key', { value: 'acp' });
    if (options.signedOut !== true) signIn(host, spec.ferret);
  }
  return { host, probe, harness, spec, calls, acp, runner, starts };
}

test('the app signs in to the owner HOME that the kernel shares, with a sealed environment', async () => {
  const f = await fixture({ signInVersion: true });
  try {
    const answer = await f.host.request('POST', '/v1/antigravity/sign-in');
    expect(answer.status).toBe(200);
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]?.program).toBe('script');
    expect(f.starts[0]?.options).toMatchObject({ sealed: true, env: { HOME: '/home/owner' } });
    expect(f.host.rootText('agent-homes', 'antigravity-sign-in')).toBeUndefined();
  } finally {
    await f.host.stop();
  }
});

/** What a sign-in leaves in a private home: agy's token file. Its contents are never read, so a stub stands in. */
const signIn = (host: { putRoot(name: 'agent-homes', relative: string, text: string): void }, ferret: string) =>
  host.putRoot('agent-homes', `${ferret}/home/${ANTIGRAVITY_TOKEN_FILE}`, 'stub');

test('a default pane whose sign-in is dead says it is signed out, before typing into the first-run menu', async () => {
  const f = await fixture({ signedOut: true });
  for (const screen of [
    'Welcome to the Antigravity CLI. You are currently not signed in.\nSelect login method:\n> 1. Continue with Google',
    '\u001b[32mWelcome to the Antigravity CLI. You are currently not signed in.\u001b[0m',
  ])
    expect(f.harness.startFailure?.(screen)).toBe(ANTIGRAVITY_SIGNED_OUT);
  expect(f.harness.startFailure?.('Describe your next engineering task here…')).toBeUndefined();
  expect(f.harness.startFailure?.('A reply mentioning not signed in')).toBeUndefined();
  // The missing-file sentence stays one sentence; the dead-sign-in words are the two that were decided.
  expect(ANTIGRAVITY_NOT_SIGNED_IN.match(/[.!?](?:\s|$)/gu)).toHaveLength(1);
  expect(ANTIGRAVITY_SIGNED_OUT).toBe('Antigravity is signed out on this computer. Sign in again.');
  await f.host.stop();
});

harnessConformance('registered Antigravity', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

async function launched(f: Awaited<ReturnType<typeof fixture>>, how: 'start' | 'resume', conversation = 'c-1') {
  await f.harness.prepareHome(f.spec);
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

/** The sign-in routes over a flow that can run nothing: these tests are about the harness, not the sign-in. */
const inertSignInRoutes = () => ({
  ...antigravitySignInRoutes(
    new AntigravitySignInFlow({
      program: async () => undefined,
      spawn: async () => {
        throw new Error('no program here');
      },
      nowMs: () => 0,
      after: () => () => undefined,
    }),
  ),
  ...antigravityUsageRoutes({ read: () => Promise.reject(new Error('no usage here')) }),
});

describe('whether this machine is signed in to Antigravity', () => {
  const USAGE = JSON.stringify({
    command: {
      data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.4 }] }] },
    },
  });
  test('says yes only when agy’s own usage command answers with a limit', async () => {
    const f = await fixture({ usageText: USAGE });
    try {
      expect(await f.harness.runtime?.signedIn?.()).toBe('yes');
      expect(f.starts.find(start => start.options?.env !== undefined)?.options).toMatchObject({ sealed: true });
    } finally {
      await f.host.stop();
    }
  });
  test('cannot say, never "no" and never "yes", when the command fails or answers with nothing readable', async () => {
    const failing = await fixture();
    try {
      expect(await failing.harness.runtime?.signedIn?.()).toBe('unknown');
    } finally {
      await failing.host.stop();
    }
    const odd = await fixture({ usageText: '{"command":{"data":{"groups":[]}}}' });
    try {
      expect(await odd.harness.runtime?.signedIn?.()).toBe('unknown');
    } finally {
      await odd.host.stop();
    }
  });
});

describe('Antigravity on one machine sign-in', () => {
  test('it declares a machine sign-in, accepts no login kind, and discovers the binary by its version', async () => {
    const f = await fixture();
    expect(f.harness.runtime?.signIn).toBe('machine');
    expect(f.harness.accepts).toEqual([]);
    expect(f.harness.runtime?.binary).toBe(FAKE_AGY);
    expect(await f.harness.discover()).toEqual({
      found: true,
      binary: FAKE_AGY,
      version: '1.5.7',
      source: 'configured',
    });
    expect((await f.harness.runtime?.models('antigravity'))?.default).toBe('gemini-3.8-flash');
    await f.host.stop();
  });
  test('a configured binary that no longer exists is "not installed" with the Install sentence, not a thrown ENOENT', async () => {
    const f = await fixture({ binary: '/nonexistent/agy' });
    expect(await f.harness.discover()).toEqual({
      found: false,
      reason: 'Install it yourself: antigravity.google/download · needs a Google sign-in',
    });
    expect(await f.harness.runtime?.detect()).toMatchObject({ found: false });
    expect(await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    await f.host.stop();
  });
  test('with no configured binary it is found on the PATH by name', async () => {
    const f = await fixture({ binary: null });
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_AGY, version: '1.5.7', source: 'path' });
    expect(f.harness.runtime?.binary).toBe('agy');
    await f.host.stop();
  });
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const f = await fixture({ binary: null, local: true });
    expect(await f.harness.discover()).toEqual({ found: true, binary: LOCAL_AGY, version: '1.5.7', source: 'path' });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('found nowhere is "not installed", never a throw', async () => {
    const f = await fixture({ binary: null, nowhere: true });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('a home that is not a canonical absolute path, a ferret id that is not plain, and an MCP argument that is not text are refused', async () => {
    expect(() => isolatedEnvironment('relative/home')).toThrow('canonical absolute private home');
    expect(() => isolatedEnvironment('/a/../b')).toThrow('canonical absolute private home');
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
    await f.host.stop();
  });
  test('the manifest lets the plugin run the pinned program by its own file name (the stub kernel in install.test.ts cannot see this rule)', async () => {
    // This plugin's OWN kernel: the one the daemon half is built with, whose spawn the host checks against the manifest.
    let own: KernelPorts | undefined;
    const spy = implementDaemon(manifest, {
      build(ctx) {
        own = ctx.kernel;
        return {
          routes: inertSignInRoutes(),
          hooks: {
            'harnesses:antigravity': antigravityHarness(
              ctx.kernel,
              () => ({ permissionMode: 'skip' }),
              () => fakeAcp().api,
            ),
            'start.decide': async () => ({ allow: true }),
          },
        };
      },
    });
    const host = await testHost({
      plugins: [harnessOwner, spy],
      spawn: program => ({ exitCode: 0, signal: null, stdout: `ran ${program}`, stderr: '' }),
    });
    const pinned = `/state/antigravity/downloads/agy/${ANTIGRAVITY_VERSION}/${ANTIGRAVITY_MEMBER}`;
    // The host refuses an undeclared program before it spawns anything: a declared name matches the program's basename.
    expect(await own?.spawn.run(pinned, ['--version'], { sealed: true })).toMatchObject({ exitCode: 0 });
    await host.stop();
  });
  test('a launch of the pinned copy trusts that exact path with the ACP runner and runs it as `<pinned> acp`', async () => {
    let own: KernelPorts | undefined;
    let harness: Harness | undefined;
    const pinnedAcp = fakeAcp();
    const spy = implementDaemon(manifest, {
      build(ctx) {
        own = ctx.kernel;
        harness = antigravityHarness(
          ctx.kernel,
          () => ({ permissionMode: 'skip' }),
          () => pinnedAcp.api,
        );
        return {
          routes: inertSignInRoutes(),
          hooks: { 'harnesses:antigravity': harness, 'start.decide': async () => ({ allow: true }) },
        };
      },
    });
    const host = await testHost({
      plugins: [harnessOwner, spy],
      spawn(_program, args) {
        // Only the pinned copy answers `--version`; the real program is never needed to see which chain a launch declares.
        return args[0] === '--version'
          ? { exitCode: 0, signal: null, stdout: `agy ${ANTIGRAVITY_VERSION}\n`, stderr: '' }
          : { exitCode: 1, signal: null, stdout: '', stderr: '' };
      },
    });
    const downloads = own?.roots.root('downloads');
    const at = downloads?.resolve(`agy/${ANTIGRAVITY_VERSION}/${ANTIGRAVITY_MEMBER}`);
    if (downloads === undefined || at === undefined || !at.ok || harness === undefined)
      throw new Error('no downloads root');
    await downloads.publish(at.value, new TextEncoder().encode('pinned'), { mode: 0o700 });
    const { login: _none, ...base } = sampleLaunchSpec('antigravity');
    const spec = { ...base, home: await harness.homeFor(base.ferret), model: 'gemini-3.8-flash' };
    const runner = new FakeRunner();
    Object.defineProperty(runner, 'key', { value: 'acp' });
    signIn(host, base.ferret);
    let run: RunSpec | undefined;
    const start = runner.start.bind(runner);
    runner.start = (async (given: RunSpec) => {
      run = given;
      return await start(given);
    }) as never;
    expect((await harness.start(spec as never, runner, emptyChildEnvironment())).ok).toBe(true);
    // A limited ferret binds mid-chain (systemd-run -> env), and the first turn only moves along the chain to this last name.
    expect(run?.execChain).toBeUndefined();
    expect(run?.command).toContain(at.value);
    expect(run?.command.at(-1)).toBe('acp');
    expect(pinnedAcp.trusted).toEqual([at.value]);
    await host.stop();
  });
  test('a launch of the pinned copy on a pane execs through env and ends on that file’s own name, "antigravity" (the name the pane reports), never "agy"', async () => {
    let own: KernelPorts | undefined;
    let harness: Harness | undefined;
    const spy = implementDaemon(manifest, {
      build(ctx) {
        own = ctx.kernel;
        harness = antigravityHarness(
          ctx.kernel,
          () => ({ permissionMode: 'skip' }),
          () => undefined,
        );
        return {
          routes: inertSignInRoutes(),
          hooks: { 'harnesses:antigravity': harness, 'start.decide': async () => ({ allow: true }) },
        };
      },
    });
    const host = await testHost({
      plugins: [harnessOwner, spy],
      spawn(_program, args) {
        return args[0] === '--version'
          ? { exitCode: 0, signal: null, stdout: `agy ${ANTIGRAVITY_VERSION}\n`, stderr: '' }
          : { exitCode: 1, signal: null, stdout: '', stderr: '' };
      },
    });
    const downloads = own?.roots.root('downloads');
    const at = downloads?.resolve(`agy/${ANTIGRAVITY_VERSION}/${ANTIGRAVITY_MEMBER}`);
    if (downloads === undefined || at === undefined || !at.ok || harness === undefined)
      throw new Error('no downloads root');
    await downloads.publish(at.value, new TextEncoder().encode('pinned'), { mode: 0o700 });
    const { login: _none, ...base } = sampleLaunchSpec('antigravity');
    const spec = { ...base, home: await harness.homeFor(base.ferret), model: 'gemini-3.8-flash' };
    const runner = new FakeRunner();
    let run: RunSpec | undefined;
    const start = runner.start.bind(runner);
    runner.start = (async (given: RunSpec) => {
      run = given;
      return await start(given);
    }) as never;
    expect((await harness.start(spec as never, runner, emptyChildEnvironment())).ok).toBe(true);
    // A limited ferret binds mid-chain (systemd-run -> env), and the first turn only moves along the chain to this last name.
    expect(run?.execChain).toEqual(['env', ANTIGRAVITY_MEMBER]);
    expect(run?.command).toContain(at.value);
    await host.stop();
  });
  test('a missing binary leads with the install link (a 2-line clamp keeps it) then says it needs a Google sign-in, and a start is unavailable', async () => {
    const f = await fixture({ binary: '/nonexistent/agy' });
    const found = await f.harness.discover();
    expect(found.found).toBe(false);
    const reason = found.found ? '' : found.reason;
    expect(reason.startsWith('Install it yourself: antigravity.google/download')).toBe(true);
    expect(reason).toContain('needs a Google sign-in');
    expect(await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('prepareHome writes the instructions, the MCP profile and quiet settings under the ferret’s own HOME only', async () => {
    const f = await fixture();
    await f.harness.prepareHome({
      ...f.spec,
      instructions: [{ id: 'base', text: 'Be brief.' } as never],
      parts: [
        { kind: 'instruction', id: 'test', text: 'Finish the task.' },
        { kind: 'mcp', name: 'local', config: { command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } } },
        { kind: 'mcp', name: 'remote', config: { type: 'http', url: 'http://127.0.0.1:7488/mcp' } },
      ],
    });
    expect(f.host.rootText('agent-homes', 'f1/home/.gemini/GEMINI.md')).toContain('Finish the task.');
    expect(f.host.rootText('agent-homes', 'f1/home/.gemini/GEMINI.md')).toContain('Be brief.');
    const mcp = JSON.parse(f.host.rootText('agent-homes', 'f1/home/.gemini/config/mcp_config.json') ?? 'null');
    expect(mcp.mcpServers.local).toEqual({ command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } });
    expect(mcp.mcpServers.remote).toEqual({ serverUrl: 'http://127.0.0.1:7488/mcp' });
    const settings = JSON.parse(
      f.host.rootText('agent-homes', 'f1/home/.gemini/antigravity-cli/settings.json') ?? 'null',
    );
    expect(settings).toMatchObject({ showFeedbackSurvey: false, trustedWorkspaces: [f.spec.folder] });
    await expect(
      f.harness.prepareHome({ ...f.spec, parts: [{ kind: 'mcp', name: 'broken', config: { command: 42 } }] }),
    ).rejects.toThrow('unsupported MCP command');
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
    expect(
      JSON.parse(f.host.rootText('agent-homes', 'f1/home/.gemini/config/mcp_config.json') ?? 'null'),
    ).toMatchObject({
      mcpServers: {
        aws: { command: 'aws-mcp', args: [] },
        docs: { serverUrl: 'https://docs.example.test/mcp' },
        ferretry: { command: 'fy', args: ['mcp', 'serve'] },
      },
    });
    const written = JSON.parse(f.host.rootText('agent-homes', 'f1/home/.gemini/config/mcp_config.json') ?? 'null');
    // Nothing else: no repository server that nobody approved, and no other name.
    expect(Object.keys(written.mcpServers ?? written.mcp.servers)).toEqual(['aws', 'docs', 'ferretry']);
    // The catalog never copies a Vault reference into the file: the launch is refused rather than written partly.
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow(
      'An Antigravity MCP server "vaulted" names a Vault secret in a place Antigravity cannot read it from. In this ferret’s Info › Context › MCP, turn "This ferret" off for "vaulted", then try again.',
    );
    await f.host.stop();
  });
  test('a Ferretry login or a forged capability is refused: the sign-in is the machine’s own', async () => {
    const f = await fixture();
    await expect(f.harness.prepareHome({ ...f.spec, login: 'work' })).rejects.toThrow('signs in once on this machine');
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow('not_shared');
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('a start skips permission prompts, pins the model slug at the asked effort, and isolates HOME (the pane, by default)', async () => {
    const f = await fixture();
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.harness).toBe('antigravity');
    expect(run.acp).toBeUndefined();
    expect(run.screenReader).toBeDefined();
    expect(run.command).toContain('--dangerously-skip-permissions');
    expect(run.command.join(' ')).toContain('--model gemini-3.8-flash-high');
    expect(run.command).toContain(`HOME=${f.spec.home}/home`);
    expect(run.command).toContain('GEMINI_API_KEY');
    expect(run.command.some(part => part === 'DBUS_SESSION_BUS_ADDRESS')).toBe(false);
    expect(run.command).not.toContain('--conversation');
    expect(run.command.at(-1)).not.toBe('acp');
    expect(answer.ok && answer.value.harnessConversation).toBeUndefined();
    expect(f.acp.trusted).toEqual([]);
    await f.host.stop();
  });
  test('a pane resume of a recorded conversation names it; auto permission mode keeps the prompts', async () => {
    const f = await fixture();
    f.host.setConfig('harness-antigravity.yaml', { binary: FAKE_AGY, permissionMode: 'auto' });
    const { run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(run.command.join(' ')).toContain('--conversation c0ffee00-0000-4000-8000-000000000002');
    expect(run.command).not.toContain('--dangerously-skip-permissions');
    await f.host.stop();
  });
  test('a start runs agy as an ACP agent: the one-time allow is taken, the model and effort are its own options, HOME is isolated', async () => {
    const f = await fixture({ route: 'acp' });
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.harness).toBe('antigravity');
    expect(run.acp).toEqual({
      mcpServers: [],
      resume: 'session/resume',
      // The only agent held so far.
      runsOn: true,
      permissions: 'allow-once',
      config: { model: 'gemini-3.8-flash', thought_level: 'high' },
    });
    expect(run.command.at(-1)).toBe('acp');
    expect(run.command).not.toContain('--dangerously-skip-permissions');
    expect(run.command).not.toContain('--model');
    expect(run.command).toContain(`HOME=${f.spec.home}/home`);
    expect(run.command).toContain('GEMINI_API_KEY');
    expect(run.command.some(part => part === 'DBUS_SESSION_BUS_ADDRESS')).toBe(false);
    expect(run.screenReader).toBeUndefined();
    // The runner starts only what a harness named: the program and the variables the command sets.
    expect(f.acp.trusted).toEqual([FAKE_AGY]);
    expect(f.acp.environment).toEqual(['HOME', 'TMPDIR', 'AGY_CLI_DISABLE_AUTO_UPDATE']);
    // The ACP session id is the conversation a relaunch resumes.
    expect(answer.ok && answer.value.harnessConversation).toBe(SESSION);
    await f.host.stop();
  });
  test('a start with no model sets no option, and one whose session id is not known records none', async () => {
    const f = await fixture({ route: 'acp', acp: { session: undefined } });
    const { model: _model, ...rest } = f.spec;
    f.spec = rest as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.acp?.config).toBeUndefined();
    expect(answer.ok && answer.value.harnessConversation).toBeUndefined();
    await f.host.stop();
  });
  test('a resume names the recorded session and keeps it; auto permission mode asks a person', async () => {
    const f = await fixture({ route: 'acp' });
    f.host.setConfig('harness-antigravity.yaml', { binary: FAKE_AGY, permissionMode: 'auto' });
    const { answer, run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(run.acp?.permissions).toBe('ask');
    expect(run.acp?.resume).toBe('session/resume');
    expect(answer.ok && answer.value.harnessConversation).toBe('c0ffee00-0000-4000-8000-000000000002');
    await f.host.stop();
  });
  test('a resume agy cannot answer (it lost the session) starts a new conversation, as the pane always did', async () => {
    const f = await fixture({ route: 'acp', acp: { session: 'c0ffee00-0000-4000-8000-000000000009' } });
    f.runner.resume = (async () => ({ ok: false, error: 'unavailable' })) as never;
    const { answer, run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(f.runner.starts).toBe(1);
    expect(run.acp?.resume).toBe('session/resume');
    expect(answer.ok && answer.value.harnessConversation).toBe('c0ffee00-0000-4000-8000-000000000009');
    // A start that cannot happen either is still refused, with the runner's own answer.
    f.runner.start = (async () => ({ ok: false, error: 'unavailable' })) as never;
    expect(await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'c-1')).toEqual({
      ok: false,
      error: 'unavailable',
    });
    await f.host.stop();
  });
  test('a relaunch prefers session/resume, falls back to session/load when agy refuses it, and only then starts fresh', async () => {
    const f = await fixture({ route: 'acp', acp: { session: 'c0ffee00-0000-4000-8000-000000000009' } });
    const asked: { how: string | undefined; conversation: string }[] = [];
    let refusing = 2;
    f.runner.resume = (async (spec: RunSpec, conversation: string) => {
      asked.push({ how: spec.acp?.resume, conversation });
      if (refusing-- > 0) return { ok: false, error: 'failed' };
      return { ok: true, value: { handle: '%1', pid: 1, startedAt: 0 } };
    }) as never;
    // resume refused, load answers: the conversation is kept.
    refusing = 1;
    const loaded = await f.harness.resume(
      f.spec,
      f.runner,
      emptyChildEnvironment(),
      'c0ffee00-0000-4000-8000-000000000002',
    );
    expect(asked).toEqual([
      { how: 'session/resume', conversation: 'c0ffee00-0000-4000-8000-000000000002' },
      { how: 'session/load', conversation: 'c0ffee00-0000-4000-8000-000000000002' },
    ]);
    expect(f.runner.starts).toBe(0);
    expect(loaded.ok && loaded.value.harnessConversation).toBe('c0ffee00-0000-4000-8000-000000000002');
    // resume answers first time: load is never asked.
    asked.length = 0;
    refusing = 0;
    await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'c0ffee00-0000-4000-8000-000000000002');
    expect(asked.map(call => call.how)).toEqual(['session/resume']);
    // both refused: a fresh start, and its own session is the one recorded.
    asked.length = 0;
    refusing = 2;
    const fresh = await f.harness.resume(
      f.spec,
      f.runner,
      emptyChildEnvironment(),
      'c0ffee00-0000-4000-8000-000000000002',
    );
    expect(asked.map(call => call.how)).toEqual(['session/resume', 'session/load']);
    expect(f.runner.starts).toBe(1);
    expect(fresh.ok && fresh.value.harnessConversation).toBe('c0ffee00-0000-4000-8000-000000000009');
    await f.host.stop();
  });
  test('an attach cancels a turn agy may have resumed by itself, so the ferret starts idle; a fresh start cancels nothing', async () => {
    const f = await fixture({ route: 'acp' });
    const started = await f.harness.start(f.spec, f.runner, emptyChildEnvironment());
    expect(started.ok).toBe(true);
    expect(f.runner.stops).toEqual([]);
    const resumed = await f.harness.resume(
      f.spec,
      f.runner,
      emptyChildEnvironment(),
      'c0ffee00-0000-4000-8000-000000000002',
    );
    expect(resumed.ok).toBe(true);
    // `session/cancel` through the runner's own stop, asked even when the runner thinks the agent idle (the resumed turn may not have spoken yet).
    expect(f.runner.stops).toHaveLength(1);
    expect(f.runner.stops[0]?.stop).toEqual({ key: 'Escape', whenIdle: true });
    // A runner that cannot be asked to stop, or one that refuses, never fails the launch.
    f.runner.fail = { kind: 'not_ready', why: 'exited' } as never;
    expect((await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'c-3')).ok).toBe(true);
    // A runner with no `stopTurn` at all.
    const plain = { key: 'acp', start: f.runner.start.bind(f.runner), resume: f.runner.resume.bind(f.runner) } as never;
    f.runner.fail = undefined;
    expect((await f.harness.resume(f.spec, plain, emptyChildEnvironment(), 'c-4')).ok).toBe(true);
    await f.host.stop();
  });
  test('an ACP start in a home with no agy sign-in is refused in one plain sentence, and nothing starts', async () => {
    const f = await fixture({ route: 'acp', signedOut: true });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow(ANTIGRAVITY_NOT_SIGNED_IN);
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'c-1')).rejects.toThrow('not signed in');
    expect(f.runner.starts).toBe(0);
    expect(f.acp.trusted).toEqual([]);
    // ONE sentence, and it names the remedy: sign in to agy once on this machine.
    expect(ANTIGRAVITY_NOT_SIGNED_IN).toContain('press Sign in with Google in Settings › Logins');
    expect(ANTIGRAVITY_NOT_SIGNED_IN).not.toContain('acp');
    await f.host.stop();
  });
  test('a start is refused in one sentence when the ACP runner is not there', async () => {
    const f = await fixture({ route: 'acp', noAcp: true });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow(
      'ACP runner is not available',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('another harness’s launch is refused', async () => {
    const f = await fixture();
    await expect(
      f.harness.start({ ...f.spec, harness: 'codex' } as typeof f.spec, f.runner, emptyChildEnvironment()),
    ).rejects.toThrow('not for Antigravity');
    await f.host.stop();
  });
  test('a named login or fast mode is refused before anything launches', async () => {
    const f = await fixture();
    const input = {
      ferret: f.spec.ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'antigravity',
      folder: '/work',
      by: 'owner',
    } as const;
    expect((await f.probe.decide({ ...input, login: 'work' })).reason).toContain('signs in once on this machine');
    expect((await f.probe.decide({ ...input, fast: true })).reason).toContain('fast mode');
    expect(await f.probe.decide(input)).toEqual({ allow: true });
    expect(await f.probe.decide({ ...input, harness: 'codex', login: 'x' })).toEqual({ allow: true });
    await f.host.stop();
  });
  test('the transcript, usage and messages come from the ACP session, not from a pane', async () => {
    const f = await fixture({ route: 'acp' });
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.role)).toEqual(['user', 'tool', 'tool', 'assistant']);
    expect(entries.at(-1)?.text).toBe('ok');
    expect(await f.harness.transcript.read(f.spec.ferret, entries[1]?.id, 1)).toEqual(entries.slice(2, 3));
    expect(await f.harness.transcript.find(f.spec.ferret, entries[3]?.id ?? '')).toEqual(entries[3]);
    expect(await f.harness.usage.turns(f.spec.ferret)).toMatchObject([{ turn: 1, inputTokens: 11, outputTokens: 7 }]);
    expect(await f.harness.conversations.list()).toEqual([]);
    expect(f.harness.facts).toMatchObject({ instructionFile: 'GEMINI.md' });
    expect((await f.harness.deliver(f.spec.ferret, {} as never, { id: 'm1', text: 'hi' })).status).toBe('refused');
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toEqual({
      id: 'f1:1',
      text: 'wri',
    });
    expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    await f.host.stop();
  });
  test('a launch follows the runner the ferret’s record names, never a setting: a pane ferret shows nothing the ACP runner has, an ACP ferret keeps its conversation', async () => {
    // No static runner at all: the route of a NEW ferret is `runnerFor`'s (channel.test.ts), asked once at creation.
    const off = await fixture({ acp: { runs: false } });
    expect(off.harness.runner).toBeUndefined();
    expect(off.harness.runnerFor).toBeDefined();
    expect(off.harness.screenReader).toBeDefined();
    expect(await off.harness.transcript.read(off.spec.ferret)).toEqual([]);
    expect(await off.harness.transcript.find(off.spec.ferret, 'x')).toBeUndefined();
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    for await (const _ of off.harness.transcript.follow(off.spec.ferret, abort.signal)) throw new Error('nothing');
    expect(await off.harness.usage.turns(off.spec.ferret)).toEqual([]);
    expect(await off.harness.replyDraft?.(off.spec.ferret, new AbortController().signal)).toBeUndefined();
    // A ferret that started as a pane relaunches as one (its record's runner is not the ACP one).
    const on = await fixture({ acp: { runs: false } });
    const pane = await launched(on, 'start');
    expect(pane.run.acp).toBeUndefined();
    expect(pane.run.command).not.toContain('acp');
    expect(on.acp.trusted).toEqual([]);
    // A ferret created on the ACP route stays one whatever its runtime says now, with its conversation and its messages.
    const kept = await fixture({ route: 'acp' });
    expect(kept.harness.runner).toBeUndefined();
    const acpRun = await launched(kept, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(acpRun.run.command.at(-1)).toBe('acp');
    expect((await kept.harness.transcript.read(kept.spec.ferret)).length).toBeGreaterThan(0);
    // Ferrets decides how a message is sent by whether the harness HAS an `inject` (a pane ferret with one is answered busy and
    // queued, and a Retry at an idle pane is refused): no setting adds one, so a default pane ferret's sends are base's.
    // Stop is named for every ferret, never from the setting (Ferrets reads it as a property): an ACP ferret keeps its Stop with
    // the setting off, and a pane ferret has it too.
    for (const f of [off, on, kept]) {
      expect('inject' in f.harness).toBe(false);
      expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    }
    for (const f of [off, on, kept]) await f.host.stop();
  });
  test('Live replies off: a default runtime launches the pane (typed); an explicit protocol still runs ACP; on is unchanged', async () => {
    const channels: Record<string, 'default' | 'typed' | 'protocol'> = {
      plain: 'default',
      normal: 'typed',
      live: 'protocol',
    };
    const runtimes = { channel: async (id: string) => channels[id] };
    const off = await fixture({ runtimes, liveReplies: false });
    expect(await off.harness.runnerFor?.('plain')).toBeUndefined();
    expect(await off.harness.runnerFor?.('other')).toBeUndefined();
    expect(await off.harness.runnerFor?.('normal')).toBeUndefined();
    expect(await off.harness.runnerFor?.('live')).toBe('acp');
    const on = await fixture({ runtimes, liveReplies: true });
    expect(await on.harness.runnerFor?.('plain')).toBe('acp');
    expect(await on.harness.runnerFor?.('normal')).toBeUndefined();
    expect(await on.harness.runnerFor?.('live')).toBe('acp');
    for (const f of [off, on]) await f.host.stop();
  });
  test('runnerFor reads only the cached channel, without discovery or a Logins roster read', async () => {
    const asked: string[] = [];
    const f = await fixture({
      runtimes: {
        async channel(id) {
          asked.push(id);
          return 'protocol';
        },
        get() {
          throw new Error('catalog discovery and credential reads must not run');
        },
      },
    });
    expect(await f.harness.runnerFor?.('agy-main')).toBe('acp');
    expect(asked).toEqual(['agy-main']);
    await f.host.stop();
    const none = await fixture();
    await expect(none.harness.runnerFor?.('agy-main')).rejects.toThrow('runtime channel');
    await none.host.stop();
  });
  test('without the ACP runner a ferret has no transcript and no draft', async () => {
    const f = await fixture({ noAcp: true });
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    await f.host.stop();
  });
  test('loosening the binary or the permission mode is held; tightening is not', () => {
    const base = { permissionMode: 'skip' } as const;
    expect(ANTIGRAVITY_CONFIG.loosens({ ...base, permissionMode: 'auto' }, base)).toHaveLength(1);
    expect(ANTIGRAVITY_CONFIG.loosens(base, { ...base, permissionMode: 'auto' })).toHaveLength(0);
    expect(ANTIGRAVITY_CONFIG.loosens(base, { ...base, binary: '/other' })).toHaveLength(1);
  });
  test('an old `acp:` line is dropped when the file is read, with no conversion; any other unknown key is still refused', () => {
    expect(HarnessConfigSchema.parse({ acp: true, permissionMode: 'auto' })).toEqual({ permissionMode: 'auto' });
    expect(HarnessConfigSchema.parse({ acp: false })).toEqual({ permissionMode: 'skip' });
    expect(HarnessConfigSchema.safeParse({ acp: true, other: 1 }).success).toBe(false);
    expect(HarnessConfigSchema.parse({ binary: '/x' })).toEqual({ binary: '/x', permissionMode: 'skip' });
  });
  test('ACP starts and resumes accept both legacy and unified token files, and refuse unrelated files', async () => {
    expect(ANTIGRAVITY_TOKEN_FILE).toBe('.gemini/antigravity-cli/antigravity-oauth-token-unified');
    const started = async (file: string | undefined) => {
      const f = await fixture({ route: 'acp', signedOut: true });
      if (file !== undefined) f.host.putRoot('agent-homes', `${f.spec.ferret}/home/${file}`, 'stub');
      const result = await f.harness.start(f.spec, f.runner, emptyChildEnvironment()).then(
        answer => answer.ok,
        () => 'refused',
      );
      await f.host.stop();
      return result;
    };
    expect(await started(undefined)).toBe('refused');
    expect(await started('.gemini/antigravity-cli/antigravity-oauth-token-x')).toBe('refused');
    expect(await started(ANTIGRAVITY_TOKEN_FILE)).toBe(true);
    expect(await started('.gemini/antigravity-cli/antigravity-oauth-token')).toBe(true);
    for (const file of [ANTIGRAVITY_TOKEN_FILE, '.gemini/antigravity-cli/antigravity-oauth-token']) {
      const f = await fixture({ route: 'acp', signedOut: true });
      f.host.putRoot('agent-homes', `${f.spec.ferret}/home/${file}`, 'stub');
      expect((await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'legacy-session')).ok).toBe(true);
      await f.host.stop();
    }
  });
});
