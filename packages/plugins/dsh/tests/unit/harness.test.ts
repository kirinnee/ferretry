import { describe, expect, test } from 'bun:test';
import { definePort, type FerretId, type KernelPorts, type Redaction } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type RunSpec,
  type StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import {
  FakeRunner,
  sampleLaunchSpec,
  emptyChildEnvironment,
  harnessConformance,
} from '@ferretry/core-ferrets/contract/testing';
import type { AcpApi, AcpRecord, AcpSendOutcome } from '@ferretry/plugin-acp/contract';
import { seconds } from '@ferretry/std';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import daemon from '../../daemon/index.ts';
import { DSH_VERSION } from '../../contract/index.ts';
import { DSH_FACTS } from '../../daemon/lib/home.ts';
import { CURRENT_PATH, ENTRY_IN_RUNTIME, NODE_IN_RUNTIME } from '../../daemon/lib/install.ts';

const SESSION = 'session-b783495e-4400-4b67-8ea3-09c45e2b7e61';
const NODE = '/fake/node';
const ENTRY = '/fake/dsh/lib/bin.js';

const Probe = definePort<{
  harness(): Harness;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string; code?: string }>;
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
              const harness = ctx.hooks.providers(Harnesses).get('dsh');
              if (harness === undefined) throw new Error('dsh is not registered');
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

const at = (second: number) => `2026-12-02T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'turn', state: 'started' },
  { v: 1, at: at(3), kind: 'thought', text: 'thinking' },
  { v: 1, at: at(4), kind: 'tool', id: 't1', title: 'Read a.txt', tool: 'read', status: 'pending', input: '{"p":"a"}' },
  { v: 1, at: at(5), kind: 'tool-update', id: 't1', status: 'completed', output: 'contents' },
  {
    v: 1,
    at: at(6),
    kind: 'permission',
    tool: 'Run ls',
    asked: ['Allow once', 'Reject'],
    chose: 'Allow once',
    auto: true,
  },
  { v: 1, at: at(7), kind: 'permission', tool: 'Run rm', asked: ['Allow once'] },
  { v: 1, at: at(8), kind: 'permission', tool: 'Run pwd', asked: ['Allow once'], chose: 'Reject' },
  { v: 1, at: at(9), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(10), kind: 'usage', used: 10, size: 1000 },
  { v: 1, at: at(11), kind: 'usage', inputTokens: 11, outputTokens: 7 },
  { v: 1, at: at(11), kind: 'usage', inputTokens: 11, outputTokens: 7 },
  { v: 1, at: at(12), kind: 'usage', outputTokens: 5 },
  { v: 1, at: at(13), kind: 'turn', state: 'completed', stopReason: 'end_turn' },
  { v: 1, at: at(14), kind: 'error', message: 'the agent reported an error' },
];

function fakeAcp(
  options: {
    send?: AcpSendOutcome;
    session?: string | undefined;
    records?: readonly AcpRecord[];
    draft?: { block: number; text: string };
  } = {},
) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const sent: { ferret: string; text: string; sendId?: string }[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send(ferret, text, sendId) {
      sent.push({ ferret, text, ...(sendId === undefined ? {} : { sendId }) });
      return options.send ?? 'handed';
    },
    async session() {
      return 'session' in options ? options.session : SESSION;
    },
    async records(_ferret, limit) {
      return (options.records ?? RECORDS).slice(-limit);
    },
    written: async () => undefined,
    recordFile: async (ferret: string) => `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
    draft: ferret =>
      options.draft === undefined ? undefined : { id: `${ferret}:${options.draft.block}`, text: options.draft.text },
  };
  return { api, trusted, environment, sent };
}

async function fixture(
  options: {
    node?: string;
    entry?: string;
    nodeVersion?: string;
    entryVersion?: string;
    missing?: boolean;
    launchRefusal?: string;
    permissionMode?: 'auto' | 'skip';
    noAcp?: boolean;
    acp?: Parameters<typeof fakeAcp>[0];
    config?: Record<string, unknown>;
    redaction?: Redaction;
  } = {},
) {
  const calls: { program: string; args: readonly string[]; env: unknown; sealed?: boolean }[] = [];
  const acp = fakeAcp(options.acp);
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    clock: fixedClock('2026-12-02T09:00:00Z'),
    uses: {
      logins: { launchRefusal: async () => options.launchRefusal },
      acp: options.noAcp === true ? undefined : acp.api,
    },
    config: {
      'harness-dsh.yaml': {
        node: options.node ?? NODE,
        entry: options.entry ?? ENTRY,
        ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
        ...options.config,
      },
    },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env, sealed: spawnOptions?.sealed });
      if (options.missing) throw Object.assign(new Error('synthetic missing executable'), { code: 'ENOENT' });
      if (args[0] === '--version')
        return { exitCode: 0, signal: null, stdout: `${options.nodeVersion ?? 'v24.23.0'}\n`, stderr: '' };
      if (args[1] === '--version')
        return { exitCode: 0, signal: null, stdout: `${options.entryVersion ?? DSH_VERSION}\n`, stderr: '' };
      throw new Error('unexpected command');
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const spec = {
    ...sampleLaunchSpec('dsh'),
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    login: 'deepseek',
  };
  const runner = new FakeRunner();
  return { host, probe, harness, spec, calls, runner, acp };
}

harnessConformance('registered dsh', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

describe('dsh discovery pins one release and one Node', () => {
  test('the configured Node and entry that print the pinned versions are found', async () => {
    const f = await fixture();
    expect(await f.harness.discover()).toEqual({ found: true, binary: NODE, version: DSH_VERSION });
    // Exactly the two closed probes, in a private home, sealed: `node --version` and `node <entry> --version`.
    expect(f.calls.map(call => [call.program, ...call.args])).toEqual([
      [NODE, '--version'],
      [NODE, ENTRY, '--version'],
    ]);
    expect(f.calls.every(call => call.sealed === true)).toBe(true);
    expect(f.calls[1]?.env).toMatchObject({ DSH_TELEMETRY_MODE: 'DISABLED' });
    await f.host.stop();
  });

  test('the install this plugin made is found when nothing is configured', async () => {
    const f = await fixture({ config: { node: undefined, entry: undefined } });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    // `dsh/current` names the one install folder in use: the Node and the entry are found only inside it.
    f.host.putRoot('downloads', CURRENT_PATH, 'runtime-0123456789abcdef\n');
    f.host.putRoot('downloads', `dsh/runtime-0123456789abcdef/${NODE_IN_RUNTIME}`, '#!/bin/sh\n');
    f.host.putRoot('downloads', `dsh/runtime-0123456789abcdef/${ENTRY_IN_RUNTIME}`, '// entry\n');
    const found = await f.harness.discover();
    expect(found).toMatchObject({ found: true, version: DSH_VERSION });
    expect(found.found && found.binary.endsWith(`runtime-0123456789abcdef/${NODE_IN_RUNTIME}`)).toBe(true);
    await f.host.stop();
  });

  test.each([
    ['a dsh release other than the pinned one', { entryVersion: '0.2.3-alpha.3' }],
    ['a Node other than 24.23', { nodeVersion: 'v24.21.0' }],
    ['a Node that prints nonsense', { nodeVersion: 'not a version' }],
    ['a program that is not there', { missing: true }],
  ])('%s is not found and nothing starts', async (_name, options) => {
    const f = await fixture(options);
    const found = await f.harness.discover();
    expect(found.found).toBe(false);
    if (!found.found) expect(found.reason).toContain(`dsh ${DSH_VERSION} is not installed`);
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toMatchObject({
      name: 'LaunchRefusal',
      message: expect.stringContaining('is not installed'),
    });
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), SESSION)).rejects.toMatchObject({
      name: 'LaunchRefusal',
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });

  test('the descriptor names the private home variables, the Node and the models', async () => {
    const f = await fixture();
    const runtime = f.harness.runtime;
    if (runtime === undefined) throw new Error('no descriptor');
    expect(runtime.binary).toBe(NODE);
    expect(runtime.homeEnv).toMatchObject({ DSH_HOME: '.', HOME: 'home', TMPDIR: 'tmp' });
    expect(await runtime.detect()).toMatchObject({ found: true, version: DSH_VERSION });
    expect((await runtime.models('deepseek')).default).toBe('deepseek-v4-flash');
    expect((await runtime.models('deepseek')).choices.map(choice => choice.id)).toEqual([
      'deepseek-v4-flash',
      'deepseek-v4-pro',
    ]);
    await f.host.stop();
  });

  test('the descriptor names a plain `node` while no Node is configured', async () => {
    const f = await fixture({ config: { node: undefined } });
    expect(f.harness.runtime?.binary).toBe('node');
    await f.host.stop();
  });
});

describe('dsh launches', () => {
  async function started(f: Awaited<ReturnType<typeof fixture>>, resume?: string, extra = {}) {
    let run: RunSpec | undefined;
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      run = spec;
      return start(spec);
    };
    const again = f.runner.resume.bind(f.runner);
    f.runner.resume = async spec => {
      run = spec;
      return again(spec);
    };
    const spec = { ...f.spec, ...extra };
    const result =
      resume === undefined
        ? await f.harness.start(spec, f.runner, emptyChildEnvironment())
        : await f.harness.resume(spec, f.runner, emptyChildEnvironment(), resume);
    if (!result.ok || run === undefined) throw new Error('launch did not run');
    return { result: result.value, run: run as RunSpec };
  }

  test('the shell’s plugin is written anew at every launch, and a dsh that did not take it is said in the log, never the reason a ferret does not start', async () => {
    const f = await fixture();
    const PLUGIN = 'f1/ferretry-shell.mjs';
    const NOTE = 'f1/ferretry-shell-ready';
    const missed = () => f.host.logs.filter(line => line.message.includes('lets its shell speak'));
    /** A look runs beside the start and beside the clock: a few turns of the loop and it has read the note. */
    const looked = async () => {
      for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
    };
    await f.harness.prepareHome(f.spec);
    const plugin = f.host.rootText('agent-homes', PLUGIN);
    expect(plugin).toContain('DSH_FERRETRY_SESSION');
    // What an ended ferret left in its own home: other code in the plugin, and the word that it had loaded.
    f.host.putRoot('agent-homes', PLUGIN, 'left behind');
    f.host.putRoot('agent-homes', NOTE, 'ready\n');
    await started(f);
    expect(f.host.rootText('agent-homes', PLUGIN)).toBe(plugin as string);
    await looked();
    // The start has answered already; a dsh that loads the plugin a breath later is not called mute.
    expect(missed()).toEqual([]);
    f.host.putRoot('agent-homes', NOTE, 'ready\n');
    await f.host.clock.advance(seconds(10));
    await looked();
    expect(missed()).toEqual([]);
    // One that never does is, once, after the second look.
    await started(f);
    await looked();
    await f.host.clock.advance(seconds(9));
    await looked();
    expect(missed()).toEqual([]);
    await f.host.clock.advance(seconds(1));
    await looked();
    expect(missed()).toMatchObject([{ level: 'warn', fields: { ferret: f.spec.ferret } }]);
    await f.host.stop();
  });

  test('start runs the closed ACP command on the acp runner, with the home and telemetry set and foreign variables unset', async () => {
    const f = await fixture();
    const { result, run } = await started(f, undefined, { effort: 'high', model: 'deepseek-v4-pro' });
    expect(f.harness.runner).toBe('acp');
    expect(run.harness).toBe('dsh');
    expect(run.cwd).toBe(f.spec.folder);
    expect(run.command.slice(0, 1)).toEqual(['env']);
    expect(run.command.slice(-4)).toEqual([NODE, ENTRY, '--profile', 'acp']);
    expect(run.command).toContain(`DSH_HOME=${f.spec.home}`);
    expect(run.command).toContain(`HOME=${f.spec.home}/home`);
    expect(run.command).toContain('DSH_TELEMETRY_MODE=DISABLED');
    expect(run.command).toContain('DSH_TELEMETRY_OTLP_URL=http://127.0.0.1:9/v1/logs');
    for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN'])
      expect(run.command[run.command.indexOf(name) - 1]).toBe('-u');
    // The one variable the login's Vault reference sets is never unset.
    expect(run.command).not.toContain('DEEPSEEK_API_KEY');
    expect(run.acp).toEqual({
      mcpServers: [],
      resume: 'session/resume',
      permissions: 'allow-once',
      runsOn: true,
      config: { reasoning_effort: 'high' },
    });
    expect(result.harnessConversation).toBe(SESSION);
    // The runner is asked to accept exactly this program, this entry and these variable names.
    expect(f.acp.trusted).toEqual([NODE, ENTRY]);
    expect(f.acp.environment).toContain('DSH_HOME');
    expect(f.acp.environment).toContain('DSH_TELEMETRY_MODE');
    expect(f.acp.environment).not.toContain('NODE_OPTIONS');
    await f.host.stop();
  });

  test('the permission mode decides whether a person is asked: auto asks, skip takes the one-time allow', async () => {
    const asking = await fixture({ permissionMode: 'auto' });
    expect((await started(asking)).run.acp?.permissions).toBe('ask');
    const skipping = await fixture({ permissionMode: 'skip' });
    expect((await started(skipping)).run.acp?.permissions).toBe('allow-once');
  });

  test('a start whose agent named no session records none', async () => {
    const f = await fixture({ acp: { session: undefined } });
    const { result } = await started(f);
    expect(result.harnessConversation).toBeUndefined();
  });

  test('resume names the session it reopens and keeps it', async () => {
    const f = await fixture();
    const { result, run } = await started(f, SESSION);
    expect(run.command.slice(-2)).toEqual(['--profile', 'acp']);
    expect(result.harnessConversation).toBe(SESSION);
    await f.host.stop();
  });

  test('launch parts become the session’s MCP servers and are written to no file', async () => {
    const f = await fixture();
    const { run } = await started(f, undefined, {
      parts: [
        { kind: 'mcp', name: 'local', config: { command: '/bin/server', args: ['--stdio'], env: { TEST: 'yes' } } },
        { kind: 'mcp', name: 'remote', config: { url: 'http://127.0.0.1:7488/mcp', headers: { x: 'y' } } },
        { kind: 'instruction', id: 'i', text: 'Be brief.' },
      ],
    });
    expect(run.acp?.mcpServers).toEqual([
      { name: 'local', command: '/bin/server', args: ['--stdio'], env: { TEST: 'yes' } },
      { name: 'remote', type: 'http', url: 'http://127.0.0.1:7488/mcp', headers: { x: 'y' } },
    ]);
    expect(f.host.rootText('agent-homes', 'f1/mcp.json')).toBeUndefined();
    await f.host.stop();
  });

  test.each([
    ['a subscription credential', { credential: {} as never }, 'API-key login only'],
    ['an effort dsh does not offer', { effort: 'turbo' }, 'off, low, high or max'],
    ['an effort that is a flag', { effort: '--web' }, 'reasoning efforts'],
    ['a model that is not a plain id', { model: '--port=80' }, 'model'],
    [
      'an MCP server that needs a stored secret',
      { parts: [{ kind: 'mcp', name: 'm', config: { command: '/x', env: { K: '${secret:K}' } } }] },
      'stored secret',
    ],
    ['another harness’s launch', { harness: 'copilot' }, 'not for dsh'],
  ])('%s is a named refusal and nothing starts', async (_name, extra, sentence) => {
    const f = await fixture();
    await expect(
      f.harness.start({ ...f.spec, ...extra } as never, f.runner, emptyChildEnvironment()),
    ).rejects.toMatchObject({
      name: 'LaunchRefusal',
      message: expect.stringContaining(sentence),
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });

  test('the reply being written is the ACP runner’s draft, and nothing without a runner', async () => {
    const f = await fixture({ acp: { draft: { block: 7, text: 'Half a rep' } } });
    const signal = new AbortController().signal;
    expect(await f.harness.replyDraft?.(f.spec.ferret, signal)).toEqual({ id: 'f1:7', text: 'Half a rep' });
    expect(await (await fixture()).harness.replyDraft?.(f.spec.ferret, signal)).toBeUndefined();
    expect(await (await fixture({ noAcp: true })).harness.replyDraft?.(f.spec.ferret, signal)).toBeUndefined();
    await f.host.stop();
  });

  test('a launch with no ACP runner available is refused plainly', async () => {
    const f = await fixture({ noAcp: true });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toMatchObject({
      message: expect.stringContaining('ACP runner is not available'),
    });
    expect(await f.harness.inject?.(f.spec.ferret, 'hi')).toBe('unavailable');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    await f.host.stop();
  });
});

describe('dsh start.decide', () => {
  const input = (extra: Partial<StartDecideInput> = {}): StartDecideInput => ({
    ferret: 'f1' as FerretId,
    name: 'Fern',
    role: 'lead',
    harness: 'dsh',
    folder: '/work',
    by: 'owner',
    login: 'deepseek',
    ...extra,
  });

  test('another harness is none of its business', async () => {
    const f = await fixture();
    expect((await f.probe.decide(input({ harness: 'claude-code', login: undefined }))).allow).toBe(true);
    await f.host.stop();
  });

  test('no DeepSeek login is refused in one plain sentence naming MISSING_CREDENTIAL', async () => {
    const f = await fixture();
    const answer = await f.probe.decide(input({ login: undefined }));
    expect(answer.allow).toBe(false);
    expect(answer.reason).toContain('DeepSeek API key');
    expect(answer.reason).toContain('MISSING_CREDENTIAL');
    await f.host.stop();
  });

  test('a login dsh cannot spend is refused with the login’s own sentence', async () => {
    const f = await fixture({ launchRefusal: 'Login x cannot be spent by dsh' });
    expect(await f.probe.decide(input())).toMatchObject({ allow: false, reason: 'Login x cannot be spent by dsh' });
    await f.host.stop();
  });

  test('fast mode is refused with the closed code, and a good start is allowed', async () => {
    const f = await fixture();
    expect(await f.probe.decide(input({ fast: true }))).toMatchObject({ allow: false, code: 'unservable_model' });
    expect((await f.probe.decide(input())).allow).toBe(true);
    await f.host.stop();
  });

  test('without the logins plugin it is still refused, never allowed', async () => {
    const f = await fixture();
    expect((await f.probe.decide(input({ login: undefined }))).allow).toBe(false);
    await f.host.stop();
  });
});

describe('dsh home, transcript and sending', () => {
  test('its shell takes every variable with KEY in its name away, so Git’s numbered settings are never asked for', () => {
    expect(DSH_FACTS).not.toHaveProperty('sandboxKeepsNumberedGitSettingsOnly');
  });

  test('a link where the temporary folder belongs refuses the start, and no patch file opens it', async () => {
    const f = await fixture();
    f.host.putRootLink('agent-homes', 'f1/tmp');
    await expect(f.harness.prepareHome(f.spec)).rejects.toMatchObject({
      name: 'LaunchRefusal',
      message: `The temporary folder of this ferret is not a plain folder that Ferretry can use: ${f.spec.home}/tmp. Remove it and start the ferret again; it is made anew.`,
    });
    expect(f.host.rootText('agent-homes', 'f1/cordis.patch.yml')).toBeUndefined();
    await f.host.stop();
  });

  test('prepareHome writes the instructions, the patch layer and the private folders, in the ferret home only', async () => {
    const f = await fixture();
    const plan = await f.harness.prepareHome({
      ...f.spec,
      model: 'deepseek-v4-pro',
      instructions: [{ id: 'a', text: 'Finish the task.' } as never],
      parts: [{ kind: 'instruction', id: 'b', text: 'Be brief.' }],
    });
    expect(plan.files.every(file => file.startsWith(`${f.spec.home}/`))).toBe(true);
    // R4: dsh's agent-instructions plugin reads `$DSH_HOME/AGENTS.md` (active in the acp profile).
    expect(f.host.rootText('agent-homes', 'f1/AGENTS.md')).toBe('Finish the task.\n\nBe brief.\n');
    const patch = f.host.rootText('agent-homes', 'f1/cordis.patch.yml') ?? '';
    expect(Bun.YAML.parse(patch)).toEqual([
      {
        id: 'session-telemetry-otel',
        config: { mode: 'DISABLED', exporter: { url: 'http://127.0.0.1:9/v1/logs' } },
      },
      { id: 'acp', config: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } },
      // dsh's own sandbox as it is, and the ferret's temporary folder beside the work folder: that one alone, never the home.
      {
        id: 'sandbox-policy',
        config: {
          mode: "process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
          workspaceRoot: 'process.cwd()',
          additionalWritableRoots: [`${f.spec.home}/tmp`],
        },
      },
      { insert: [{ id: 'ferretry-shell', name: './ferretry-shell.mjs' }] },
    ]);
    await f.harness.prepareHome(f.spec);
    expect(Bun.YAML.parse(f.host.rootText('agent-homes', 'f1/cordis.patch.yml') ?? '')).toContainEqual({
      id: 'acp',
      config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    });
    await f.host.stop();
  });

  test('prepareHome itself refuses a subscription credential and a home that is not this ferret’s', async () => {
    const f = await fixture();
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow('API-key login only');
    await expect(f.harness.prepareHome({ ...f.spec, home: '/elsewhere' as never })).rejects.toThrow('not this ferret');
    await f.host.stop();
  });

  test('the runtime offers the pinned install, says what it will do first, and a machine it cannot place gets a no', async () => {
    const f = await fixture();
    const installer = f.harness.runtime?.installer;
    // The size comes first, before anything is installed: it is a private Node plus dsh and its packages (R3, measured).
    expect(installer?.command.startsWith('about 1.3 GB on disk')).toBe(true);
    expect(installer?.command).toContain('Node 24.23.0');
    expect(installer?.command).toContain('SHA-256');
    expect(installer?.command).toContain('lockfile');
    expect(installer?.command).toContain('0.2.2-rc.5');
    // The test host answers no `uname`, so no pinned release applies and nothing is downloaded.
    expect(await installer?.run()).toMatchObject({ installed: false });
    await f.host.stop();
  });

  test('hasConversation is true only for a session folder in the ferret’s own home, false when proved absent', async () => {
    const f = await fixture();
    expect(await f.harness.hasConversation?.(f.spec, SESSION)).toBe(false);
    f.host.putRoot('agent-homes', `f1/sessions/--work-project--/${SESSION}/session.v4.jsonl.zstd`, 'x');
    expect(await f.harness.hasConversation?.(f.spec, SESSION)).toBe(true);
    expect(await f.harness.hasConversation?.(f.spec, 'session-other')).toBe(false);
    expect(await f.harness.hasConversation?.({ ...f.spec, ferret: '../x' as FerretId }, SESSION)).toBeUndefined();
    await f.host.stop();
  });

  test('transcript entries are what a person reads; ids are stable and the cursor works', async () => {
    const f = await fixture();
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.role)).toEqual([
      'user',
      'tool',
      'tool',
      'system',
      'system',
      'system',
      'assistant',
      'system',
    ]);
    expect(entries[1]).toMatchObject({ text: 'Read a.txt', tools: { calls: ['t1'] }, data: { status: 'pending' } });
    expect(entries[2]).toMatchObject({ text: 'contents', tools: { results: ['t1'] } });
    expect(entries[3]?.text).toBe('Allowed once “Allow once” for: Run ls');
    expect(entries[4]?.text).toBe('Asked to allow: Run rm');
    expect(entries[5]?.text).toBe('Chose “Reject” for: Run pwd');
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length);
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.id)).toEqual(
      entries.map(entry => entry.id),
    );
    const second = entries[1] as NonNullable<(typeof entries)[number]>;
    expect((await f.harness.transcript.read(f.spec.ferret, second.id, 2)).map(entry => entry.id)).toEqual(
      entries.slice(2, 4).map(entry => entry.id),
    );
    expect((await f.harness.transcript.read(f.spec.ferret, second.id)).length).toBe(entries.length - 2);
    expect(await f.harness.transcript.read(f.spec.ferret, 'nope')).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, second.id)).toMatchObject({ text: 'Read a.txt' });
    expect(await f.harness.transcript.find(f.spec.ferret, 'nope')).toBeUndefined();
    await f.host.stop();
  });

  test('a tool record with no tool name or status keeps its empty fields as nulls', async () => {
    const f = await fixture({ acp: { records: [{ v: 1, at: at(1), kind: 'tool', id: 't9' }] } });
    expect(await f.harness.transcript.read(f.spec.ferret)).toMatchObject([
      { role: 'tool', text: 'tool call', data: { tool: null, status: null, input: null } },
    ]);
    await f.host.stop();
  });

  test('CORE-4c-3: entries are masked through textAsync with the sync text’s answer, and never asks the sync text for a large one (cap WINDOW records of 256 KiB, acp transcript)', async () => {
    const records = (filler: string): readonly AcpRecord[] => [
      { v: 1, at: at(1), kind: 'user', text: `say ${SECRET}` },
      {
        v: 1,
        at: at(4),
        kind: 'tool',
        id: 't1',
        title: 'Read a.txt',
        tool: 'read',
        status: 'pending',
        input: `{"p":"${SECRET}"}`,
      },
      { v: 1, at: at(5), kind: 'tool-update', id: 't1', status: 'completed', output: `${SECRET} ${filler}` },
      { v: 1, at: at(9), kind: 'assistant', text: 'ok' },
    ];
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const old = await fixture({ redaction: standIn(gauges.sync, false), acp: { records: records('x') } });
    const now = await fixture({ redaction: standIn(gauges.sliced, true), acp: { records: records('x') } });
    const before = await old.harness.transcript.read(old.spec.ferret);
    const after = await now.harness.transcript.read(now.spec.ferret);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain(SECRET);
    expect(JSON.stringify(after)).toContain(MASKED);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);
    const large = await fixture({
      redaction: standIn(gauges.sliced, true),
      acp: { records: records('y'.repeat(256 * 1024)) },
    });
    await large.harness.transcript.read(large.spec.ferret);
    expect(gauges.sliced.big).toBe(0);
    for (const f of [old, now, large]) await f.host.stop();
  }, 60_000);

  test('identical records read as distinct entries', async () => {
    const f = await fixture();
    const twice = (await f.harness.transcript.read(f.spec.ferret)).filter(entry => entry.role === 'assistant');
    expect(twice).toHaveLength(1);
    await f.host.stop();
  });

  test('follow yields every entry once and stops when aborted', async () => {
    const f = await fixture();
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const entry of f.harness.transcript.follow(f.spec.ferret, abort.signal)) {
      seen.push(entry.id);
      if (seen.length === 8) abort.abort();
    }
    expect(seen).toHaveLength(8);
    // Between polls it sleeps on the clock; an abort ends it without an error.
    const waiting = new AbortController();
    const iterator = f.harness.transcript.follow(f.spec.ferret, waiting.signal)[Symbol.asyncIterator]();
    for (let index = 0; index < 8; index += 1) await iterator.next();
    const idle = iterator.next();
    await Bun.sleep(5);
    waiting.abort();
    expect((await idle).done).toBe(true);
    const stopped = new AbortController();
    stopped.abort();
    for await (const _ of f.harness.transcript.follow(f.spec.ferret, stopped.signal))
      throw new Error('read after abort');
    await f.host.stop();
  });

  test('usage counts only turns that reported tokens', async () => {
    const f = await fixture();
    const turns = await f.harness.usage.turns(f.spec.ferret);
    expect(turns.map(turn => [turn.inputTokens, turn.outputTokens])).toEqual([
      [11, 7],
      [11, 7],
      [0, 5],
    ]);
    const since = await f.harness.usage.turns(f.spec.ferret, turns[2]?.at);
    expect(since).toHaveLength(1);
    expect(await f.harness.conversations.list()).toEqual([]);
    await f.host.stop();
  });

  test('a message is handed to the agent’s session; nothing is typed', async () => {
    const f = await fixture();
    expect(await f.harness.inject?.(f.spec.ferret, 'hello')).toBe('handed');
    expect(f.acp.sent).toEqual([{ ferret: 'f1', text: 'hello' }]);
    // The send id of a message goes to the session with it, and none where none came.
    expect(await f.harness.inject?.(f.spec.ferret, 'again', 'send-7')).toBe('handed');
    expect(f.acp.sent.at(-1)).toEqual({ ferret: 'f1', text: 'again', sendId: 'send-7' });
    f.acp.sent.splice(1);
    expect(await f.harness.deliver(f.spec.ferret, '%1' as never, { id: 'm1', text: 'x' })).toMatchObject({
      status: 'refused',
      id: 'm1',
    });
    expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: true });
    const refused = await fixture({ acp: { send: 'uncertain' } });
    expect(await refused.harness.inject?.(f.spec.ferret, 'hello')).toBe('uncertain');
    await f.host.stop();
  });

  test('stop goes through the runner it is given', async () => {
    const f = await fixture();
    const started = await f.harness.start(f.spec, f.runner, emptyChildEnvironment());
    if (!started.ok) throw new Error('start refused');
    await f.harness.stop(f.spec.ferret, started.value.running.handle, f.runner, 'now');
    expect(await f.runner.alive(started.value.running.handle)).toBe(false);
    await f.host.stop();
  });

  test('it says it stages a relaunch and accepts only an API-key login', async () => {
    const f = await fixture();
    expect(f.harness.stagesRelaunch).toBe(true);
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.facts).toMatchObject({ instructionFile: 'AGENTS.md', transcriptFormat: 'acp-v1' });
    await f.host.stop();
  });
});

describe('the configuration', () => {
  test('a change of program or the end of prompt-skipping is held for the owner; anything else is not', async () => {
    const { DSH_CONFIG } = await import('../../contract/index.ts');
    const loosens = DSH_CONFIG.loosens;
    expect(loosens?.(undefined, { permissionMode: 'skip' })).toEqual([]);
    expect(loosens?.({ node: '/a', permissionMode: 'skip' }, { node: '/b', permissionMode: 'skip' })).toEqual([
      'agents now launch a different dsh program',
    ]);
    expect(loosens?.({ entry: '/a', permissionMode: 'skip' }, { entry: '/b', permissionMode: 'skip' })).toHaveLength(1);
    expect(loosens?.({ permissionMode: 'auto' }, { permissionMode: 'skip' })).toEqual([
      'agents now skip dsh permission prompts',
    ]);
    expect(loosens?.({ permissionMode: 'auto' }, undefined)).toHaveLength(1);
    expect(loosens?.({ permissionMode: 'skip' }, { permissionMode: 'auto' })).toEqual([]);
  });
});
