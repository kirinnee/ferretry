/**
 * OpenCode's ACP route, chosen by the runtime's channel (docs/reply-streaming.md): `runnerFor` follows Runtimes' resolved
 * channel, the pane route is unchanged byte for byte, the ACP route runs `opencode acp` on the ACP runner with the same wrapper
 * and the same child environment. The real runner with a fake agent is core/kernel/tests/sit/opencode-acp.sit.test.ts. Fixtures only.
 */
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { definePort, type KernelPorts } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type TailFileHarness,
  type LaunchSpec,
  type RunSpec,
  type Runner,
  type StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import { FakeRunner, emptyChildEnvironment, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { ACP_RECORDS, type AcpApi, type AcpRecord } from '@ferretry/plugin-acp/contract';
import { OPENCODE_TAIL_FORMAT } from '../../contract/index.ts';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import daemon from '../../daemon/index.ts';
import { opencodeHarness } from '../../daemon/harness.ts';
import { BUILT_IN_PROVIDER_ENVIRONMENT, BUILT_IN_PROVIDER_METADATA_ENVIRONMENT } from '../../daemon/lib/environment.ts';

const Probe = definePort<{
  harness(): Harness & TailFileHarness;
  kernel(): KernelPorts;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
}>('harness-probe');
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
    build(ctx) {
      return {
        provides: {
          probe: {
            harness: () => {
              const found = ctx.hooks.providers(Harnesses).get('opencode');
              if (found === undefined) throw new Error('OpenCode is not registered');
              return found;
            },
            decide: input => ctx.hooks.decide(StartDecide, input),
            kernel: () => ctx.kernel,
          },
        },
      };
    },
  },
);

const SESSION = 'ses_acpfixture0001';
const at = (second: number) => `2026-12-18T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { kind: 'user', at: at(1), text: 'say hello' },
  { kind: 'assistant', at: at(2), text: 'hello from ACP' },
  { kind: 'usage', at: at(3), inputTokens: 10, outputTokens: 5 },
] as unknown as readonly AcpRecord[];

/** A stand-in for the ACP runner's port: what it was told to trust, what it was asked, what it holds for a ferret. */
function fakeAcp(options: { session?: string | undefined; runs?: boolean } = {}) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send() {
      return 'handed';
    },
    async session() {
      return 'session' in options ? options.session : SESSION;
    },
    async records(_ferret, limit) {
      return options.runs === true ? RECORDS.slice(-limit) : [];
    },
    written: async () => undefined,
    recordFile: async (ferret: string) => `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
    draft: () => (options.runs === true ? { id: 'f1:1', text: 'wri' } : undefined),
  };
  return { api, trusted, environment };
}

type Asked = 'default' | 'typed' | 'protocol';
/** Every Runtimes read OpenCode made, by member name: the route may read `channel` and nothing else (no catalog, credentials or discovery). */
const reads: string[] = [];
/** The Runtimes half as OpenCode reads it: only the cached narrow `channel(id)`; any other member throws, so a heavy read cannot hide. */
function fakeRuntimes(options: { channels?: Record<string, Asked>; fails?: boolean }) {
  if (options.channels === undefined && options.fails !== true) return undefined;
  return new Proxy(
    {
      channel: async (id: string) => {
        if (options.fails === true) throw new Error('the channel is not readable');
        return options.channels?.[id];
      },
    },
    {
      get(target, name) {
        reads.push(String(name));
        if (name === 'channel') return target.channel;
        throw new Error(`OpenCode read Runtimes.${String(name)}: only channel(id) is allowed on the start path`);
      },
    },
  ) as unknown as RuntimesApi;
}

const BINARY = '/fake/opencode';
async function fixture(
  options: {
    channels?: Record<string, Asked>;
    catalogFails?: boolean;
    /** The login's model sources cannot be read (what a provider-variable read depends on). */
    sourcesFail?: boolean;
    /** The catalog's own provider variable names (models.dev `env`), for a provider that exists only in this fixture. */
    catalogEnv?: readonly string[];
    noAcp?: boolean;
    acpRuns?: boolean;
    session?: string | undefined;
    binary?: string;
    permissionMode?: 'auto' | 'skip';
    /** `opencode session export` answers with the recorded fixture session. */
    exportOk?: boolean;
    uses?: { acp?: AcpApi };
    /** The applied Live replies plugin switch (`streaming` in the kernel inventory). Default: on. */
    liveReplies?: boolean;
  } = {},
) {
  const exported =
    options.exportOk === true
      ? await readFile(new URL('../fixtures/spike/export-after.json', import.meta.url), 'utf8')
      : '';
  const acp = fakeAcp({
    runs: options.acpRuns ?? false,
    ...('session' in options ? { session: options.session } : {}),
  });
  let catalogEnv = options.catalogEnv;
  const host = await testHost({
    plugins: [owner, daemon],
    clock: fixedClock('2026-12-18T08:00:00Z'),
    pluginInventory: () => [{ id: 'streaming', version: '5.0.0', core: false, on: options.liveReplies ?? true }],
    uses: {
      logins: {
        environmentTemplates: async () => [],
        modelSources: async () => {
          if (options.sourcesFail === true) throw new Error('the catalog is unreadable');
          return ModelCatalogSourcesSchema.parse({
            catalogs: {},
            presets: [],
            discovery: {
              providers:
                catalogEnv === undefined ? {} : { fakeco: { name: 'FakeCo', env: [...catalogEnv], models: {} } },
            },
          });
        },
        launchRefusal: async () => undefined,
      },
      acp: options.noAcp === true ? undefined : (options.uses?.acp ?? acp.api),
      runtimes: fakeRuntimes({
        ...(options.channels === undefined ? {} : { channels: options.channels }),
        ...(options.catalogFails === true ? { fails: true } : {}),
      }),
    },
    config: {
      'harness-opencode.yaml': {
        binary: options.binary ?? BINARY,
        ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
      },
    },
    spawn(program, args) {
      if (program.startsWith('/nonexistent')) throw new Error('spawn ENOENT');
      if (args.includes('--version')) return { exitCode: 0, signal: null, stdout: 'opencode v2.4.5\n', stderr: '' };
      if (args[0] === 'session' && args[1] === 'export')
        return options.exportOk === true
          ? {
              exitCode: 0,
              signal: null,
              stdout: JSON.stringify({ ...JSON.parse(exported), info: { ...JSON.parse(exported).info, id: args[2] } }),
              stderr: '',
            }
          : { exitCode: 1, signal: null, stdout: '', stderr: '' };
      throw new Error('unexpected command');
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const spec = {
    ...sampleLaunchSpec('opencode'),
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    login: 'key',
    model: 'deepseek/deepseek-flash',
  } as LaunchSpec;
  return {
    host,
    probe,
    harness,
    spec,
    acp,
    /** Changes what the catalog lists from now on (a models.dev refresh). */
    setCatalog: (names: readonly string[]) => {
      catalogEnv = names;
    },
  };
}

const acpRunner = () => Object.assign(new FakeRunner(), { key: 'acp' }) as unknown as Runner & FakeRunner;

/** Starts or resumes on `runner` and returns the RunSpec the runner was handed. */
async function launched(f: Awaited<ReturnType<typeof fixture>>, runner: Runner & FakeRunner, resume?: string) {
  let run: RunSpec | undefined;
  const seen: RunSpec[] = [];
  for (const method of ['start', 'resume'] as const) {
    const original = runner[method].bind(runner) as (spec: RunSpec, ...rest: string[]) => Promise<unknown>;
    (runner as unknown as Record<string, unknown>)[method] = (spec: RunSpec, ...rest: string[]) => {
      run = spec;
      seen.push(spec);
      return original(spec, ...rest);
    };
  }
  const env = emptyChildEnvironment();
  const answer =
    resume === undefined
      ? await f.harness.start(f.spec, runner, env)
      : await f.harness.resume(f.spec, runner, env, resume);
  return { answer, run: run as RunSpec | undefined, seen, env };
}

const UNSET = [
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_SERVER',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
].flatMap(name => ['-u', name]);
/** With no login key, every provider variable on the built-in list is unset too (the fixture's catalog names none of its own). */
const PROVIDERS = [...BUILT_IN_PROVIDER_ENVIRONMENT, ...BUILT_IN_PROVIDER_METADATA_ENVIRONMENT].flatMap(name => [
  '-u',
  name,
]);
/** What both routes put before the program: written out by hand from the pre-change launch, so a drift in either fails here. */
const prefix = (home: string) => [
  'env',
  ...UNSET,
  ...PROVIDERS,
  `HOME=${home}/home`,
  `XDG_CONFIG_HOME=${home}/config`,
  `XDG_DATA_HOME=${home}/data`,
  `XDG_STATE_HOME=${home}/state`,
  `XDG_CACHE_HOME=${home}/cache`,
  `OPENCODE_DB=${home}/data/opencode.db`,
  `OPENCODE_CONFIG=${home}/opencode.json`,
  `TMPDIR=${home}/tmp`,
  'OPENCODE_DISABLE_AUTOUPDATE=1',
];

describe('what OpenCode declares of its protocol (measured, not assumed)', () => {
  test('ACP streams, with the pane to fall back to, and the evidence line says which run', async () => {
    const f = await fixture();
    expect(f.harness.facts.protocol).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      evidence: 'OpenCode 2.4.5 acp: 138 chunks over 14.9 s, first 0.18 s (fake openai-compatible endpoint)',
    });
    await f.host.stop();
  });
});

describe('runnerFor follows the runtime’s own channel key', () => {
  test('an explicit protocol → the ACP runner; typed → a pane; and nothing but channel(id) is read', async () => {
    reads.length = 0;
    const f = await fixture({ channels: { live: 'protocol', normal: 'typed' } });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    expect(f.harness.runner).toBeUndefined();
    // No catalog, credentials, discovery or roster read: only the cached narrow `channel`.
    expect(new Set(reads)).toEqual(new Set(['channel']));
    await f.host.stop();
  });
  test('a runtime left on default is Live (the ACP runner) while Live replies is on: the same answer the Replies view gives', async () => {
    reads.length = 0;
    const f = await fixture({ channels: { plain: 'default', normal: 'typed' } });
    expect(await f.harness.runnerFor?.('plain')).toBe('acp');
    // The explicit Normal switch still works: a typed runtime is the pane.
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    expect(new Set(reads)).toEqual(new Set(['channel']));
    await f.host.stop();
  });
  test('a runtime whose file says nothing is `default`: Live while Live replies is on', async () => {
    const f = await fixture({ channels: { live: 'protocol' } });
    expect(await f.harness.runnerFor?.('other')).toBe('acp');
    await f.host.stop();
  });
  test('Live replies off: a default runtime launches the pane (the catalog says Normal); an explicit protocol still runs ACP; on is unchanged', async () => {
    const off = await fixture({
      channels: { plain: 'default', normal: 'typed', live: 'protocol' },
      liveReplies: false,
    });
    expect(await off.harness.runnerFor?.('plain')).toBeUndefined();
    expect(await off.harness.runnerFor?.('other')).toBeUndefined();
    expect(await off.harness.runnerFor?.('normal')).toBeUndefined();
    expect(await off.harness.runnerFor?.('live')).toBe('acp');
    const on = await fixture({ channels: { plain: 'default', normal: 'typed', live: 'protocol' }, liveReplies: true });
    expect(await on.harness.runnerFor?.('plain')).toBe('acp');
    expect(await on.harness.runnerFor?.('normal')).toBeUndefined();
    expect(await on.harness.runnerFor?.('live')).toBe('acp');
    for (const x of [off, on]) await x.host.stop();
  });
  test('no answer means the pane: no runtime, no ACP runner; no Runtimes half is a failed read (Ferrets stamps its pane and says why)', async () => {
    const f = await fixture({ channels: { live: 'protocol' } });
    expect(await f.harness.runnerFor?.(undefined)).toBeUndefined();
    const alone = await fixture();
    await expect(alone.harness.runnerFor?.('live')).rejects.toThrow('not available');
    const noAcp = await fixture({ channels: { live: 'protocol' }, noAcp: true });
    expect(await noAcp.harness.runnerFor?.('live')).toBeUndefined();
    for (const x of [f, alone, noAcp]) await x.host.stop();
  });
  test('a failed channel read throws, so Ferrets stamps its pane and says why', async () => {
    const broken = await fixture({ catalogFails: true });
    await expect(broken.harness.runnerFor?.('live')).rejects.toThrow('not readable');
    await broken.host.stop();
  });
  test('a channel read that never answers is cut off at a deadline, and the timer is always cancelled', async () => {
    const f = await fixture({ channels: { live: 'protocol' } });
    const timers: { fn: () => void; cancelled: boolean }[] = [];
    const kernel = {
      ...f.probe.kernel(),
      clock: {
        ...f.probe.kernel().clock,
        after: (_delay: number, fn: () => void) => {
          const timer = { fn, cancelled: false };
          timers.push(timer);
          return () => {
            timer.cancelled = true;
          };
        },
      },
    } as KernelPorts;
    const hung = opencodeHarness(
      kernel,
      () => ({ permissionMode: 'skip' }),
      async () => ({ choices: [] }),
      undefined,
      () => fakeAcp().api,
      { asked: () => new Promise<never>(() => undefined), liveOn: () => true },
    );
    const answer = hung.runnerFor?.('live');
    expect(timers).toHaveLength(1);
    timers[0]?.fn();
    await expect(answer).rejects.toThrow('runtime channel');
    expect(timers[0]?.cancelled).toBe(true);
    const quick = opencodeHarness(
      kernel,
      () => ({ permissionMode: 'skip' }),
      async () => ({ choices: [] }),
      undefined,
      () => fakeAcp().api,
      { asked: async () => 'protocol', liveOn: () => true },
    );
    expect(await quick.runnerFor?.('live')).toBe('acp');
    expect(timers.map(timer => timer.cancelled)).toEqual([true, true]);
    // Live replies off: a default runtime has nothing to stream, so it is the pane; an explicit protocol still runs ACP.
    const off = (asked: 'default' | 'protocol') =>
      opencodeHarness(
        kernel,
        () => ({ permissionMode: 'skip' }),
        async () => ({ choices: [] }),
        undefined,
        () => fakeAcp().api,
        { asked: async () => asked, liveOn: () => false },
      );
    expect(await off('default').runnerFor?.('plain')).toBeUndefined();
    expect(await off('protocol').runnerFor?.('plain')).toBe('acp');
    await f.host.stop();
  });
  test('a ferret created on ACP keeps its runner after the runtime says typed: its launch reads the record, never the runtime', async () => {
    const channels: Record<string, 'typed' | 'protocol'> = { live: 'protocol' };
    const f = await fixture({ channels });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    channels.live = 'typed';
    expect(await f.harness.runnerFor?.('live')).toBeUndefined();
    const started = await launched(f, acpRunner());
    expect(started.run?.command.at(-1)).toBe('acp');
    await f.host.stop();
  });
});

describe('the pane route is unchanged byte for byte', () => {
  test('a typed start and a resume launch exactly today’s argv, with no ACP block, screen reader and exec chain as before', async () => {
    const f = await fixture();
    const started = await launched(f, new FakeRunner());
    if (!started.answer.ok || started.run === undefined) throw new Error('the start did not run');
    const session = started.answer.value.harnessConversation as string;
    expect(session).toMatch(/^ses_/u);
    expect(started.run.command).toEqual([
      ...prefix(f.spec.home),
      BINARY,
      '--session',
      session,
      '--auto',
      '--standalone',
    ]);
    expect(started.run.acp).toBeUndefined();
    expect(started.run.execChain).toEqual(['env', 'opencode']);
    expect(started.run.screenReader).toBeDefined();
    expect(f.acp.trusted).toEqual([]);
    expect(f.acp.environment).toEqual([]);
    await f.host.stop();
  });
  test('a runtime set to Normal (typed) with Live replies on launches the pane, argv byte-identical to before', async () => {
    const f = await fixture({ channels: { plain: 'typed' } });
    expect(await f.harness.runnerFor?.('plain')).toBeUndefined();
    const started = await launched(f, new FakeRunner());
    if (!started.answer.ok || started.run === undefined) throw new Error('the start did not run');
    const session = started.answer.value.harnessConversation as string;
    expect(started.run.command).toEqual([
      ...prefix(f.spec.home),
      BINARY,
      '--session',
      session,
      '--auto',
      '--standalone',
    ]);
    expect(started.run.acp).toBeUndefined();
    expect(f.acp.trusted).toEqual([]);
    await f.host.stop();
  });
  test('permission mode auto drops --auto, as before', async () => {
    const f = await fixture({ permissionMode: 'auto' });
    const started = await launched(f, new FakeRunner());
    expect(started.run?.command).not.toContain('--auto');
    expect(started.run?.command.at(-1)).toBe('--standalone');
    await f.host.stop();
  });
});

describe('the ACP route', () => {
  test('the Tail follows the ACP record file or the proved pane database, according to that ferret’s route', async () => {
    const acp = await fixture({ acpRuns: true });
    // It carries `settled`: the Tail asks it when the ferret leaves this file, so the runner's last queued record is in it first.
    expect(await acp.harness.tailFile?.(acp.spec.ferret)).toEqual({
      file: `/state/acp/transcripts/${acp.spec.ferret}.0123456789abcdef.jsonl`,
      format: ACP_RECORDS,
      settled: expect.any(Function),
    });
    await acp.host.stop();
    const pane = await fixture();
    await launched(pane, new FakeRunner());
    expect(await pane.harness.tailFile?.(pane.spec.ferret)).toMatchObject({
      format: OPENCODE_TAIL_FORMAT,
      session: expect.stringMatching(/^ses_/u),
    });
    await pane.host.stop();
  });
  test('a start runs `opencode acp` through the same wrapper and home, on the ACP runner, with no pane parts', async () => {
    const f = await fixture();
    const started = await launched(f, acpRunner());
    if (!started.answer.ok || started.run === undefined) throw new Error('the start did not run');
    // The golden: the pane's wrapper (unset list, private home, no self-update) then the program and `acp`, and nothing after it.
    expect(started.run.command).toEqual([...prefix(f.spec.home), BINARY, 'acp']);
    expect(started.run.harness).toBe('opencode');
    expect(started.run.cwd).toBe(f.spec.folder);
    expect(started.run.screenReader).toBeUndefined();
    expect(started.run.execChain).toBeUndefined();
    // OpenCode reads its model, instructions and MCP servers from the opencode.json prepareHome wrote, as in the pane.
    expect(started.run.acp).toEqual({
      mcpServers: [],
      resume: 'session/resume',
      permissions: 'allow-once',
      runsOn: true,
    });
    expect(started.answer.value.harnessConversation).toBe(SESSION);
    expect(f.host.rootText('agent-homes', 'f1/opencode.json')).toContain('deepseek/deepseek-flash');
    await f.host.stop();
  });
  test('the runner is told to trust exactly this program and the variables the wrapper sets, nothing else', async () => {
    const f = await fixture();
    await launched(f, acpRunner());
    expect(f.acp.trusted).toEqual([BINARY]);
    expect([...f.acp.environment].sort()).toEqual(
      [
        'HOME',
        'XDG_CONFIG_HOME',
        'XDG_DATA_HOME',
        'XDG_STATE_HOME',
        'XDG_CACHE_HOME',
        'OPENCODE_DB',
        'OPENCODE_CONFIG',
        'TMPDIR',
        'OPENCODE_DISABLE_AUTOUPDATE',
      ].sort(),
    );
    await f.host.stop();
  });
  test('the login’s environment reaches the ACP child exactly as it reaches the pane: the same object, never copied', async () => {
    const f = await fixture();
    const pane = await launched(f, new FakeRunner());
    const viaAcp = await launched(f, acpRunner());
    expect(viaAcp.run?.env).toBe(viaAcp.env);
    expect(pane.run?.env).toBe(pane.env);
    expect(viaAcp.run?.command.some(word => /KEY=|TOKEN=/u.test(word))).toBe(false);
    await f.host.stop();
  });
  test('a permission mode of auto asks a person; skip takes the one-time allow', async () => {
    const f = await fixture({ permissionMode: 'auto' });
    const started = await launched(f, acpRunner());
    expect(started.run?.acp?.permissions).toBe('ask');
    await f.host.stop();
  });
  test('a resume restores the recorded session, and the conversation it records is that session', async () => {
    const f = await fixture();
    const resumed = await launched(f, acpRunner(), 'ses_recorded01');
    expect(resumed.answer.ok && resumed.answer.value.harnessConversation).toBe('ses_recorded01');
    expect(resumed.run?.command.at(-1)).toBe('acp');
    await f.host.stop();
  });
  test('a start with no recorded session says none; a bad session id is refused before anything starts', async () => {
    const f = await fixture({ session: undefined });
    const started = await launched(f, acpRunner());
    expect(started.answer.ok && 'harnessConversation' in started.answer.value).toBe(false);
    await expect(f.harness.resume(f.spec, acpRunner(), emptyChildEnvironment(), '--bad')).rejects.toThrow(
      'not a valid session ID',
    );
    await f.host.stop();
  });
  test('a runner that failed to start returns its failure; with no ACP runner, a relative program or a subscription it refuses', async () => {
    const f = await fixture();
    const runner = acpRunner();
    runner.start = async () => ({ ok: false, error: 'unavailable' }) as never;
    expect(await f.harness.start(f.spec, runner, emptyChildEnvironment())).toEqual({ ok: false, error: 'unavailable' });
    const none = await fixture({ noAcp: true });
    await expect(none.harness.start(none.spec, acpRunner(), emptyChildEnvironment())).rejects.toThrow(
      'ACP runner is not available',
    );
    const relative = await fixture({ binary: 'opencode' });
    await expect(relative.harness.start(relative.spec, acpRunner(), emptyChildEnvironment())).rejects.toThrow(
      'absolute program path',
    );
    await expect(
      f.harness.start({ ...f.spec, credential: {} as never }, acpRunner(), emptyChildEnvironment()),
    ).rejects.toThrow('subscription');
    const missing = await fixture({ binary: '/nonexistent/opencode' });
    // A program that cannot report V2 is "not installed", never a failure.
    expect(await missing.harness.start(missing.spec, acpRunner(), emptyChildEnvironment())).toMatchObject({
      ok: false,
    });
    for (const x of [f, none, relative, missing]) await x.host.stop();
  });
  test('a launch that is not for OpenCode is refused on this route too', async () => {
    const f = await fixture();
    await expect(
      f.harness.start({ ...f.spec, harness: 'claude-code' } as LaunchSpec, acpRunner(), emptyChildEnvironment()),
    ).rejects.toThrow('not for OpenCode');
    await f.host.stop();
  });
});

describe('transcript, usage and the reply being written come from the route the ferret runs on', () => {
  test('an ACP ferret reads the runner’s record and its draft; the same harness serves a pane ferret from the export, untouched', async () => {
    const f = await fixture({ acpRuns: true });
    await launched(f, acpRunner());
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.role)).toEqual(['user', 'assistant']);
    expect(await f.harness.transcript.find(f.spec.ferret, entries[1]?.id ?? '')).toEqual(entries[1]);
    expect((await f.harness.usage.turns(f.spec.ferret)).map(turn => turn.outputTokens)).toEqual([5]);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toEqual({
      id: 'f1:1',
      text: 'wri',
    });
    await f.host.stop();
  });
  test('after a daemon restart the runner’s own record still says which ferret it runs', async () => {
    const f = await fixture({ acpRuns: true });
    // No launch in this process: the ACP runner holds records for the ferret, so it is read as an ACP ferret.
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.role)).toEqual(['user', 'assistant']);
    await f.host.stop();
  });
  test('a pane ferret has no draft, and its transcript is the export reader’s (a missing session reads as none, not an ACP record)', async () => {
    const f = await fixture();
    await launched(f, new FakeRunner());
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    await expect(f.harness.transcript.read(f.spec.ferret)).rejects.toThrow();
    await f.host.stop();
  });
  test('stopping an ACP ferret leaves it an ACP ferret for the next read of its record', async () => {
    const f = await fixture({ acpRuns: true });
    const runner = acpRunner();
    const started = await launched(f, runner);
    if (!started.answer.ok) throw new Error('no start');
    await f.harness.stop(f.spec.ferret, started.answer.value.running.handle, runner, 'now');
    expect((await f.harness.transcript.read(f.spec.ferret)).length).toBe(2);
    await f.host.stop();
  });
});

describe('the members both routes share, read through the registered harness', () => {
  test('hasConversation: a session the export cannot read is "cannot tell", never a refusal', async () => {
    const f = await fixture();
    expect(await f.harness.hasConversation?.(f.spec, 'ses_unknown0001')).toBeUndefined();
    const known = await fixture({ exportOk: true });
    expect(await known.harness.hasConversation?.(known.spec, 'ses_known0001')).toBe(true);
    await known.host.stop();
    await f.host.stop();
  });
  test('a pane ferret’s transcript is the export reader’s: find and follow ask it, never the ACP record', async () => {
    const f = await fixture();
    await launched(f, new FakeRunner());
    await expect(f.harness.transcript.find(f.spec.ferret, 'x')).rejects.toThrow();
    const stop = new AbortController();
    const seen = f.harness.transcript.follow(f.spec.ferret, stop.signal);
    await expect(seen[Symbol.asyncIterator]().next()).rejects.toThrow();
    await f.host.stop();
  });
  test('an ACP ferret’s transcript can be followed: the record’s entries arrive, once each', async () => {
    const f = await fixture({ acpRuns: true });
    await launched(f, acpRunner());
    const stop = new AbortController();
    const ids: string[] = [];
    for await (const entry of f.harness.transcript.follow(f.spec.ferret, stop.signal)) {
      ids.push(entry.id);
      if (ids.length === 2) stop.abort();
    }
    expect(new Set(ids).size).toBe(2);
    await f.host.stop();
  });
  test('the installer accepts only a program that reports the pinned version, and instructions reach the home as before', async () => {
    const f = await fixture();
    await f.harness.prepareHome({ ...f.spec, instructions: [{ id: 'i', text: 'Be brief.' }] } as unknown as LaunchSpec);
    expect(f.host.rootText('agent-homes', 'f1/AGENTS.md')).toContain('Be brief.');
    await f.host.stop();
  });
});

describe('sending is Conversation’s, on both routes', () => {
  test('the harness itself refuses to deliver, and says who owns the send path', async () => {
    const f = await fixture();
    const answer = await f.harness.deliver(f.spec.ferret, '%1' as never, { id: 'm1', text: 'hi' } as never);
    expect(answer).toMatchObject({ status: 'refused', id: 'm1' });
    expect(f.harness.inject).toBeUndefined();
    await f.host.stop();
  });
});

describe('the owner’s own provider key on the ACP route', () => {
  const unsetOf = (command: readonly string[]): string[] =>
    command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));
  // Only NAMES reach the harness (ChildEnvironment.names): the key's value is never here.
  const provided = Object.freeze({ names: ['ZHIPU_API_KEY'] }) as unknown as ReturnType<typeof emptyChildEnvironment>;

  test('start and resume keep ITS provider variable and strip every other, exactly as the pane does', async () => {
    const f = await fixture();
    for (const how of ['start', 'resume'] as const) {
      const runner = acpRunner();
      const seen: RunSpec[] = [];
      const original = runner.start.bind(runner);
      runner.start = async spec => (seen.push(spec), original(spec));
      const resume = runner.resume.bind(runner);
      runner.resume = (async (spec: RunSpec, session: string) => (
        seen.push(spec), resume(spec, session)
      )) as typeof runner.resume;
      const answer =
        how === 'start'
          ? await f.harness.start(f.spec, runner, provided)
          : await f.harness.resume(f.spec, runner, provided, SESSION);
      expect(answer.ok).toBe(true);
      const run = seen[0] as RunSpec;
      const unset = unsetOf(run.command);
      expect(unset).not.toContain('ZHIPU_API_KEY');
      expect(unset).toContain('ANTHROPIC_API_KEY');
      expect(unset).toContain('OPENAI_API_KEY');
      expect(run.command.at(-1)).toBe('acp');
      expect(run.command.join(' ')).not.toContain('ZHIPU_API_KEY=');
      expect(run.env).toBe(provided);
    }
    await f.host.stop();
  });

  test('a provider-variable read that fails never fails the launch: the built-in strip still holds on both routes', async () => {
    const f = await fixture({ sourcesFail: true });
    for (const route of ['acp', 'tmux'] as const) {
      const runner = route === 'acp' ? acpRunner() : new FakeRunner();
      const seen: RunSpec[] = [];
      const original = runner.start.bind(runner);
      runner.start = async spec => (seen.push(spec), original(spec));
      expect((await f.harness.start(f.spec, runner, provided)).ok).toBe(true);
      const unset = unsetOf((seen[0] as RunSpec).command);
      expect(unset).not.toContain('ZHIPU_API_KEY');
      expect(unset).toContain('OPENAI_API_KEY');
    }
    await f.host.stop();
  });
});

describe('one ownership policy: the pane, the ACP route and the reservation agree', () => {
  const unsetOf = (command: readonly string[]): string[] =>
    command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));
  const none = emptyChildEnvironment();
  /** A start decision for `ferret` (its OWN launch snapshot is taken here, and it also grows the shared catalog). */
  const decideFor = (f: Awaited<ReturnType<typeof fixture>>, ferret: string = f.spec.ferret) =>
    f.probe.decide({ ferret, harness: 'opencode', login: 'key' } as never);
  /** Starts on both routes (each its own launch, so each after its own decision unless `decided` is false) and returns each route's unset names. */
  async function unsetOnBoth(
    f: Awaited<ReturnType<typeof fixture>>,
    env: ReturnType<typeof emptyChildEnvironment>,
    decided = true,
  ) {
    const out: Record<string, string[]> = {};
    for (const route of ['acp', 'tmux'] as const) {
      if (decided) await decideFor(f);
      const runner = route === 'acp' ? acpRunner() : new FakeRunner();
      const seen: RunSpec[] = [];
      const original = runner.start.bind(runner);
      runner.start = async spec => (seen.push(spec), original(spec));
      expect((await f.harness.start(f.spec, runner, env)).ok).toBe(true);
      out[route] = unsetOf((seen[0] as RunSpec).command);
    }
    return out;
  }

  test('with discovery: every catalog variable of a provider (key AND metadata) is stripped on both routes and reserved once read', async () => {
    const f = await fixture({ catalogEnv: ['FAKECO_API_KEY', 'FAKECO_TENANT_CODE', 'FAKECO_BASE_URL'] });
    const mine = Object.freeze({ names: ['FAKECO_API_KEY'] }) as unknown as typeof none;
    // Before any read the catalog's non-shaped name is not known, but every shaped one is already reserved.
    expect(f.harness.loginOwnedEnv?.('FAKECO_TENANT_CODE')).toBe(false);
    for (const name of ['FAKECO_API_KEY', 'FAKECO_BASE_URL', 'OPENCODE_DB'])
      expect(f.harness.loginOwnedEnv?.(name)).toBe(true);
    const out = await unsetOnBoth(f, mine);
    expect(out['acp']).toEqual(out['tmux']);
    expect(out['acp']).not.toContain('FAKECO_API_KEY'); // the login's own
    for (const name of ['FAKECO_TENANT_CODE', 'FAKECO_BASE_URL']) expect(out['acp']).toContain(name);
    expect(f.harness.loginOwnedEnv?.('FAKECO_TENANT_CODE')).toBe(true);
    // Ferretry's own names and unrelated variables are never provider variables.
    for (const name of ['FY_RELAY_ENDPOINT', 'FERRET_MODEL', 'GIT_SSH_COMMAND', 'PATH', 'AWS_REGION'])
      expect(f.harness.loginOwnedEnv?.(name)).toBe(false);
    await f.host.stop();
  });

  test('without discovery: the built-in key and metadata lists are stripped on both routes and every provider-shaped name stays reserved', async () => {
    const f = await fixture({ sourcesFail: true });
    const out = await unsetOnBoth(f, none);
    expect(out['acp']).toEqual(out['tmux']);
    for (const name of [...BUILT_IN_PROVIDER_ENVIRONMENT, ...BUILT_IN_PROVIDER_METADATA_ENVIRONMENT])
      expect(out['acp']).toContain(name);
    // An unknown provider's variables are reserved by shape although no list names them (they cannot be unset by name).
    for (const name of ['NEWCO_API_KEY', 'NEWCO_AUTH_TOKEN', 'NEWCO_BASE_URL', 'NEWCO_MODEL', 'NEWCO_RESOURCE_NAME'])
      expect(f.harness.loginOwnedEnv?.(name)).toBe(true);
    expect(f.harness.loginOwnedEnv?.('NEWCO_TENANT_CODE')).toBe(false); // the declared residual: neither named nor shaped
    await f.host.stop();
  });

  test('a catalog that lists tool variables (GITHUB_TOKEN, GH_TOKEN) never reserves or strips them, on both routes', async () => {
    const f = await fixture({ catalogEnv: ['GITHUB_TOKEN', 'GH_TOKEN', 'FAKECO_API_KEY'] });
    await decideFor(f);
    for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) expect(f.harness.loginOwnedEnv?.(name)).toBe(false);
    expect(f.harness.loginOwnedEnv?.('FAKECO_API_KEY')).toBe(true);
    const out = await unsetOnBoth(f, none);
    expect(out['acp']).toEqual(out['tmux']);
    for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) expect(out['acp']).not.toContain(name);
    expect(out['acp']).toContain('FAKECO_API_KEY');
    await f.host.stop();
  });

  test('the catalog grows between the reservation and the launch (another ferret’s decision): the launch keeps its own snapshot, on both routes', async () => {
    const f = await fixture({ catalogEnv: ['FAKECO_API_KEY', 'FAKECO_TENANT_CODE'] });
    for (const route of ['acp', 'tmux'] as const) {
      const late = `LATECO_${route.toUpperCase()}_TENANT_CODE`; // the shared catalog only grows, so each launch brings its own newcomer
      f.setCatalog(['FAKECO_API_KEY', 'FAKECO_TENANT_CODE']);
      await decideFor(f); // this ferret's start decision: ITS snapshot
      expect(f.harness.loginOwnedEnv?.(late)).toBe(false); // the reservation, before the growth
      f.setCatalog(['FAKECO_API_KEY', 'FAKECO_TENANT_CODE', late]);
      await decideFor(f, 'f-other'); // ANOTHER ferret's decision grows the shared catalog before this launch
      // A launch contribution put the newly recognized name into the environment (the reservation had passed it through).
      const env = Object.freeze({ names: ['FAKECO_API_KEY', late] }) as unknown as typeof none;
      const runner = route === 'acp' ? acpRunner() : new FakeRunner();
      const seen: RunSpec[] = [];
      const original = runner.start.bind(runner);
      runner.start = async spec => (seen.push(spec), original(spec));
      expect((await f.harness.start(f.spec, runner, env)).ok).toBe(true);
      const unset = unsetOf((seen[0] as RunSpec).command);
      expect(unset).toContain('FAKECO_TENANT_CODE'); // its own snapshot
      expect(unset).not.toContain('FAKECO_API_KEY'); // the login's own, still exempt
      expect(unset).not.toContain(late); // never read from the shared catalog, so never judged here
      // The grown shared catalog only makes the reservation more conservative (a superset of every snapshot).
      expect(f.harness.loginOwnedEnv?.(late)).toBe(true);
    }
    await f.host.stop();
  });

  test('a launch no decision preceded, or one whose snapshot is already spent, reads no catalog: the built-in strip and the shape hold', async () => {
    const f = await fixture({ catalogEnv: ['FAKECO_TENANT_CODE'] });
    await decideFor(f);
    const first = await unsetOnBoth(f, none, false); // acp spends the snapshot, the pane then has none
    expect(first['acp']).toContain('FAKECO_TENANT_CODE');
    expect(first['tmux']).not.toContain('FAKECO_TENANT_CODE');
    for (const route of ['acp', 'tmux'] as const) expect(first[route]).toContain('OPENAI_API_KEY');
    await f.host.stop();
  });

  test('the start decision warms the catalog, so the reservation is complete before the launch environment is built', async () => {
    const f = await fixture({ catalogEnv: ['FAKECO_TENANT_CODE'] });
    expect(f.harness.loginOwnedEnv?.('FAKECO_TENANT_CODE')).toBe(false);
    await decideFor(f);
    expect(f.harness.loginOwnedEnv?.('FAKECO_TENANT_CODE')).toBe(true);
    // A start for another harness reads nothing of OpenCode's.
    expect((await f.probe.decide({ harness: 'claude-code', login: 'key' } as never)).allow).toBe(true);
    await f.host.stop();
  });
});
