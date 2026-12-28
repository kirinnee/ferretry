import { describe, expect, test } from 'bun:test';
import { definePort, type FerretId, type Redaction } from '@ferretry/kernel/contract';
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
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import type { LoginsApi, ModelListView } from '@ferretry/plugin-logins/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { AcpApi, AcpRecord, AcpSendOutcome, AskMode, AutoLook } from '@ferretry/plugin-acp/contract';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import daemon from '../../daemon/index.ts';
import {
  AUTO_RULES,
  metaOf,
  PROVIDER_PLAN_FILE,
  SUBSCRIPTION_REFUSAL,
  type ProviderPlan,
} from '../../contract/index.ts';

const SESSION = 'session-b783495e-4400-4b67-8ea3-09c45e2b7e61';
const FY = '/opt/ferretry/bin/fy';
const VERSION = '5.1.0';
const PLAN: ProviderPlan = {
  wire: 'anthropic-messages',
  keyVar: 'ANTHROPIC_API_KEY',
  baseUrlVar: 'ANTHROPIC_BASE_URL',
  defaultModel: 'glm-5.1',
};

const Probe = definePort<{
  harness(key: string): Harness;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string; code?: string }>;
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
            harness(key: string) {
              const harness = ctx.hooks.providers(Harnesses).get(key);
              if (harness === undefined) throw new Error(`${key} is not registered`);
              return harness;
            },
            decide: input => ctx.hooks.decide(StartDecide, input),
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
  { v: 1, at: at(3), kind: 'thought', text: 'thinking', seq: 1 },
  {
    v: 1,
    at: at(4),
    kind: 'tool',
    id: 't1',
    title: 'Read a.txt',
    tool: 'read',
    status: 'pending',
    input: '{"p":"a"}',
    seq: 2,
  },
  { v: 1, at: at(5), kind: 'tool-update', id: 't1', status: 'completed', output: 'contents', seq: 3 },
  {
    v: 1,
    at: at(6),
    kind: 'permission',
    tool: 'Run ls',
    asked: ['Allow once', 'Reject'],
    chose: 'Allow once',
    auto: true,
    seq: 4,
  },
  { v: 1, at: at(7), kind: 'permission', tool: 'Run rm', asked: ['Allow once'], seq: 5 },
  { v: 1, at: at(8), kind: 'permission', tool: 'Run pwd', asked: ['Allow once'], chose: 'Reject', seq: 6 },
  {
    v: 1,
    at: at(9),
    kind: 'app',
    id: 't1',
    seq: 7,
    app: { server: 'charts', tool: 'plot', resourceUri: 'ui://charts/plot', sha256: 'a'.repeat(64), bytes: 120 },
  },
  { v: 1, at: at(10), kind: 'compaction', trigger: 'auto', tokensBefore: 9000, tokensAfter: 1200, seq: 8 },
  { v: 1, at: at(11), kind: 'assistant', text: 'ok', seq: 9 },
  { v: 1, at: at(12), kind: 'usage', used: 10, size: 1000, seq: 10 },
  { v: 1, at: at(13), kind: 'usage', inputTokens: 11, outputTokens: 7, seq: 11 },
  { v: 1, at: at(13), kind: 'usage', inputTokens: 11, outputTokens: 7, seq: 12 },
  { v: 1, at: at(14), kind: 'usage', outputTokens: 5, seq: 13 },
  { v: 1, at: at(15), kind: 'turn', state: 'completed', stopReason: 'end_turn', seq: 14 },
  { v: 1, at: at(16), kind: 'error', message: 'the agent reported an error', seq: 15 },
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
  const sent: { ferret: string; text: string }[] = [];
  const asking = new Map<string, { mode: (ferret: string) => AskMode; auto: AutoLook | undefined }>();
  const api: AcpApi = {
    permissionsFor: (harness, mode, auto) => void asking.set(harness, { mode, auto }),
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send(ferret, text) {
      sent.push({ ferret, text });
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
  return { api, trusted, environment, sent, asking };
}

/** The REAL Logins port shape (`LoginsApi`, via its own fake): `providerPlan` answers a Result, never a bare plan. */
function logins(options: { launchRefusal?: string; plan?: Result<unknown, string> | string }): LoginsApi {
  const answer = options.plan ?? ok(PLAN);
  return {
    ...fakeLogins(),
    launchRefusal: async () => options.launchRefusal,
    providerPlan: async () => (typeof answer === 'string' ? err(answer) : (answer as Result<ProviderPlan, string>)),
    modelLists: async () => ({
      glm: {
        fetchedAt: '2026-12-02T09:00:00.000Z' as ModelListView['fetchedAt'],
        complete: true,
        ids: ['glm-5.1', 'glm-5.1-air', '--bad'],
      },
    }),
  };
}

async function fixture(
  options: {
    noFy?: boolean;
    launchRefusal?: string;
    /** What Logins answers for the login: a plan, or the one sentence it refuses with (a Result, as the real port gives). */
    plan?: Result<unknown, string> | string;
    /** The Ferretry home the kernel names for the ferret's folder; `null`: it can name none. */
    stateHome?: null;
    noAcp?: boolean;
    noLogins?: boolean;
    acp?: Parameters<typeof fakeAcp>[0];
    config?: Record<string, unknown>;
    redaction?: Redaction;
  } = {},
) {
  const loginsPort = logins(options);
  const acp = fakeAcp(options.acp);
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    clock: fixedClock('2026-12-02T09:00:00Z'),
    executables: options.noFy === true ? [] : [FY],
    searchPath: '/opt/ferretry/bin',
    stateHomeHolding: async () => (options.stateHome === null ? undefined : '/homes/five'),
    bindProgram: async path => ({
      program: path,
      check: { argv: [], expected: '' },
      verify: async () => true,
    }),
    updateHost: { release: VERSION, compiled: true, checks: false } as never,
    directories: { '/work/b': '/work/b', '/work/c': '/work/c' },
    uses: {
      logins: options.noLogins === true ? undefined : loginsPort,
      acp: options.noAcp === true ? undefined : acp.api,
      ferrets: {
        get: async (ferret: string) => (ferret === 'f1' ? ({ id: 'f1' } as never) : undefined),
        list: async () => [
          { id: 'f1', folder: '/work/a' },
          { id: 'helper', folder: '/work/b' },
          { id: 'stranger', folder: '/work/c' },
          { id: 'far' },
        ],
        mayTouch: (caller: string, target: string) => caller === 'f1' && target === 'helper',
      },
    },
    config: options.config === undefined ? {} : { 'harness-ferretry.yaml': options.config },
  });
  const probe = host.provided(Probe);
  const open = async (key: 'ferretry-free' | 'ferretry-strict') => {
    const harness = probe.harness(key);
    const spec = {
      ...sampleLaunchSpec(key),
      home: await harness.homeFor(sampleLaunchSpec().ferret),
      login: 'glm',
    };
    return { harness, spec, runner: new FakeRunner() };
  };
  return { host, probe, open, acp, logins: loginsPort };
}

for (const [key, mode, name, permissions] of [
  ['ferretry-free', 'free', 'Ferretry Free', 'allow-once'],
  // Auto and "ask every time" launch alike: the runner asks for the setting of now at each question.
  ['ferretry-strict', 'strict', 'Ferretry Strict', 'ask'],
] as const) {
  harnessConformance(`registered ${key}`, async () => {
    const f = await fixture();
    const o = await f.open(key);
    return { harness: o.harness, runner: o.runner, spec: o.spec, deliveredCount: () => 0, deliversElsewhere: true };
  });

  describe(`${key} says who it is`, () => {
    test('facts, accepted logins, the refusal sentence and the acp runner', async () => {
      const f = await fixture();
      const { harness } = await f.open(key);
      expect(harness.runner).toBe('acp');
      expect(harness.facts).toEqual({
        displayName: name,
        instructionFile: 'AGENTS.md',
        skillsDir: 'skills',
        mcp: { format: 'json', file: 'mcp.json', acp: true },
        transcriptFormat: 'acp-v1',
        catalogHalf: 'ferretry',
        protocol: {
          kind: 'acp',
          streams: true,
          typedRoute: false,
          evidence: 'fy acp v5, 2026-12-17: 139 chunks over 14.7 s, the first at 0.14 s (free mode; strict 141)',
        },
      });
      expect(harness.accepts).toEqual(['api-key', 'proxy', 'endpoint']);
      expect(harness.subscriptionRefusal).toBe(SUBSCRIPTION_REFUSAL);
      expect(harness.stagesRelaunch).toBe(true);
      await f.host.stop();
    });

    test('discovery follows the offered gate: found as built in now that it is offered, and it starts nothing', async () => {
      const f = await fixture();
      const { harness } = await f.open(key);
      expect(await harness.discover()).toMatchObject({ found: true, source: 'builtin' });
      expect(await harness.runtime?.detect()).toMatchObject({ found: true });
      await f.host.stop();
    });

    test('the runtime offers the login’s own listed models, plain ids only, and names a default only if listed', async () => {
      const f = await fixture();
      const { harness } = await f.open(key);
      const models = await harness.runtime?.models('glm');
      expect(models?.choices.map(choice => choice.id)).toEqual(['glm-5.1', 'glm-5.1-air']);
      expect(models?.default).toBe('glm-5.1');
      expect(models?.choices[0]?.variants).toEqual(['low', 'medium', 'high']);
      expect(harness.runtime?.homeEnv).toEqual({ FY_AGENT_HOME: '.' });
      await f.host.stop();
    });

    test('a login with no recorded list offers its preset catalog’s models, with the plan default', async () => {
      const f = await fixture();
      const fake = f.logins as unknown as ReturnType<typeof fakeLogins>;
      fake.setTemplates([
        {
          id: 'zai',
          kind: 'templates',
          harness: HarnessKeySchema.parse(key),
          preset: 'zai-glm',
          // A stock preset login: its Claude half carries the preset's own address and the key reference.
          claude: {
            env: {
              ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
              ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
            },
          },
        },
      ]);
      fake.setModelSources(
        ModelCatalogSourcesSchema.parse({
          catalogs: {
            zai: {
              id: 'zai',
              origin: 'built-in',
              label: 'GLM / Z.ai',
              docs: 'https://example.test/zai',
              verified: '2026-12-01',
              claude: { models: [{ id: 'glm-5.4', label: 'GLM-5.4', tier: 'best', default: true, efforts: [] }] },
            },
          },
          presets: [{ id: 'zai-glm', catalog: 'zai', variables: {} }],
        }),
      );
      const { harness } = await f.open(key);
      const models = await harness.runtime?.models('zai');
      expect(models?.choices.map(choice => choice.id)).toEqual(['glm-5.1', 'glm-5.4']);
      expect(models?.default).toBe('glm-5.1');
      await f.host.stop();
    });
  });

  describe(`${key} launches`, () => {
    async function started(
      f: Awaited<ReturnType<typeof fixture>>,
      resume?: string,
      extra: Record<string, unknown> = {},
    ) {
      const o = await f.open(key);
      let run: RunSpec | undefined;
      const start = o.runner.start.bind(o.runner);
      o.runner.start = async spec => {
        run = spec;
        return start(spec);
      };
      const again = o.runner.resume.bind(o.runner);
      o.runner.resume = async spec => {
        run = spec;
        return again(spec);
      };
      const spec = { ...o.spec, ...extra } as typeof o.spec;
      const env = emptyChildEnvironment();
      const result =
        resume === undefined
          ? await o.harness.start(spec, o.runner, env)
          : await o.harness.resume(spec, o.runner, env, resume);
      if (!result.ok || run === undefined) throw new Error('launch did not run');
      return { ...o, result: result.value, run: run as RunSpec, env };
    }

    test('start runs the closed `<fy> acp` command with the mode and home, and the runner is told exactly that', async () => {
      const f = await fixture();
      const { result, run, spec, env } = await started(f, undefined, { effort: 'high', model: 'glm-5.1' });
      expect(run.harness).toBe(key);
      expect(run.cwd).toBe(spec.folder);
      expect(run.command.slice(0, 1)).toEqual(['env']);
      expect(run.command.slice(-3)).toEqual([`FY_AGENT_HOME=${spec.home}`, FY, 'acp']);
      expect(run.command).toContain(`FY_AGENT_MODE=${mode}`);
      // On the command line, after the environment a login or a plugin filled: neither can move the ferret to another home.
      expect(run.command).toContain('FY_HOME=/homes/five');
      expect(run.acp).toEqual({
        mcpServers: [],
        resume: 'session/resume',
        permissions,
        config: { model: 'glm-5.1', reasoning_effort: 'high' },
      });
      expect(result.harnessConversation).toBe(SESSION);
      expect(f.acp.trusted).toEqual([FY]);
      expect(f.acp.environment.sort()).toEqual(['FY_AGENT_HOME', 'FY_AGENT_MODE', 'FY_AGENT_READABLE', 'FY_HOME']);
      // The child's own environment is the one the Vault composed, handed through untouched.
      expect(run.env).toBe(env);
      await f.host.stop();
    });

    test('the command keeps the session variables the Vault sets: no `env -i`, no unset of FY_SESSION_ID or FY_SESSION_TOKEN', async () => {
      const f = await fixture();
      const { run } = await started(f);
      const command = run.command;
      for (const word of ['-i', '--ignore-environment', '-']) expect(command).not.toContain(word);
      const unset = command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));
      for (const kept of [
        'FY_SESSION_ID',
        'FY_SESSION_TOKEN',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_BASE_URL',
        'OPENAI_API_KEY',
      ])
        expect(unset).not.toContain(kept);
      expect(unset).toContain('FY_TOKEN');
      expect(unset).toContain('GH_TOKEN');
      // What a development shell could set to move the ferret to another daemon, or run before its every command.
      for (const moved of ['FY_URL', 'FY_SESSION_BOARD_CAPABILITY', 'BASH_ENV']) expect(unset).toContain(moved);
      // Every `-u` is followed by a bare name, and every word before the program is `env`, a `-u` pair or an assignment.
      const program = command.indexOf(FY);
      for (const [index, word] of command.slice(1, program).entries())
        expect(word === '-u' || /^[A-Za-z_][A-Za-z0-9_]*(=.*)?$/u.test(word), `${index}: ${word}`).toBe(true);
      await f.host.stop();
    });

    test('the owner’s config decides whether a person is asked', async () => {
      const asking = await fixture({ config: { permissions: 'ask' } });
      expect((await started(asking)).run.acp?.permissions).toBe('ask');
      const skipping = await fixture({ config: { permissions: 'allow-once' } });
      expect((await started(skipping)).run.acp?.permissions).toBe('allow-once');
      const unset = await fixture();
      expect((await started(unset)).run.acp?.permissions).toBe(permissions);
    });

    test('a start whose agent named no session records none; resume names the session it reopens', async () => {
      const f = await fixture({ acp: { session: undefined } });
      expect((await started(f)).result.harnessConversation).toBeUndefined();
      const g = await fixture();
      const resumed = await started(g, SESSION);
      expect(resumed.result.harnessConversation).toBe(SESSION);
      expect(resumed.run.command.slice(-2)).toEqual([FY, 'acp']);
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
      expect(f.host.rootText('agent-homes', `${key}/f1/mcp.json`)).toBeUndefined();
      await f.host.stop();
    });

    test.each([
      ['a subscription credential', { credential: {} as never }, 'Claude Pro and Max'],
      ['an effort that is not offered', { effort: 'turbo' }, 'low, medium or high'],
      ['an effort that is a flag', { effort: '--web' }, 'reasoning efforts'],
      ['a model that is not a plain id', { model: '--port=80' }, 'model'],
      ['a login the plan cannot read', { login: undefined }, 'needs an API-key'],
      [
        'an MCP server that needs a stored secret',
        { parts: [{ kind: 'mcp', name: 'm', config: { command: '/x', env: { K: '${secret:K}' } } }] },
        'stored secret',
      ],
      ['another harness’s launch', { harness: 'copilot' }, 'not for'],
    ])('%s is a named refusal and nothing starts', async (_name, extra, sentence) => {
      const f = await fixture();
      const o = await f.open(key);
      await expect(
        o.harness.start({ ...o.spec, ...extra } as never, o.runner, emptyChildEnvironment()),
      ).rejects.toMatchObject({ name: 'LaunchRefusal', message: expect.stringContaining(sentence) });
      expect(o.runner.starts).toBe(0);
      await f.host.stop();
    });

    test('a login whose provider cannot be planned is refused with the plan’s own sentence', async () => {
      const f = await fixture({ plan: 'This preset has no tool-calling endpoint' });
      const o = await f.open(key);
      await expect(o.harness.start(o.spec, o.runner, emptyChildEnvironment())).rejects.toMatchObject({
        message: 'This preset has no tool-calling endpoint',
      });
      const g = await fixture({ noLogins: true });
      const p = await g.open(key);
      await expect(p.harness.start(p.spec, p.runner, emptyChildEnvironment())).rejects.toMatchObject({
        name: 'LaunchRefusal',
      });
      expect(o.runner.starts + p.runner.starts).toBe(0);
    });

    test('no ACP runner, or no fy beside the daemon, is refused plainly', async () => {
      const f = await fixture({ noAcp: true });
      const o = await f.open(key);
      await expect(o.harness.start(o.spec, o.runner, emptyChildEnvironment())).rejects.toMatchObject({
        message: expect.stringContaining('ACP runner is not available'),
      });
      expect(await o.harness.inject?.(o.spec.ferret, 'hi')).toBe('unavailable');
      expect(await o.harness.transcript.read(o.spec.ferret)).toEqual([]);
      expect(await o.harness.transcriptStamp?.(o.spec.ferret)).toBeUndefined();
      expect(await o.harness.transcriptTail?.(o.spec.ferret, 5)).toEqual({ kind: 'unresolved' });
      const g = await fixture({ noFy: true });
      const p = await g.open(key);
      await expect(p.harness.start(p.spec, p.runner, emptyChildEnvironment())).rejects.toMatchObject({
        message: expect.stringContaining('could not be found'),
      });
      // No home to name: its client would look in the default one, so nothing is started.
      const h = await fixture({ stateHome: null });
      const q = await h.open(key);
      await expect(q.harness.start(q.spec, q.runner, emptyChildEnvironment())).rejects.toMatchObject({
        message: expect.stringContaining('home this ferret belongs to could not be named'),
      });
      expect(o.runner.starts + p.runner.starts + q.runner.starts).toBe(0);
    });
  });

  describe(`${key} home, transcript and sending`, () => {
    test('prepareHome writes the instructions and the names-only provider plan, in the ferret home only', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const plan = await harness.prepareHome({
        ...spec,
        instructions: [{ id: 'a', text: 'Finish the task.' } as never],
        parts: [{ kind: 'instruction', id: 'b', text: 'Be brief.' }],
      });
      expect(plan.files.every(file => file.startsWith(`${spec.home}/`))).toBe(true);
      expect(f.host.rootText('agent-homes', `${key}/f1/AGENTS.md`)).toBe('Finish the task.\n\nBe brief.\n');
      expect(JSON.parse(f.host.rootText('agent-homes', `${key}/f1/${PROVIDER_PLAN_FILE}`) ?? '')).toEqual(PLAN);
      await f.host.stop();
    });

    test('prepareHome refuses a subscription credential and a home that is not this ferret’s', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      await expect(harness.prepareHome({ ...spec, credential: {} as never })).rejects.toThrow('Claude Pro and Max');
      await expect(harness.prepareHome({ ...spec, home: '/elsewhere' as never })).rejects.toThrow('not this ferret');
      await f.host.stop();
    });

    test('hasConversation is true only for a session journal in the ferret’s own home, false when proved absent', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      expect(await harness.hasConversation?.(spec, SESSION)).toBe(false);
      f.host.putRoot('agent-homes', `${key}/f1/sessions/${SESSION}/journal.jsonl`, '{}\n');
      expect(await harness.hasConversation?.(spec, SESSION)).toBe(true);
      expect(await harness.hasConversation?.(spec, 'session-other')).toBe(false);
      expect(await harness.hasConversation?.(spec, '../x')).toBe(false);
      expect(await harness.hasConversation?.({ ...spec, ferret: '../x' as FerretId }, SESSION)).toBeUndefined();
      await f.host.stop();
    });

    test('CORE-4c-3: entries are masked through textAsync with the sync text’s answer, and never asks the sync text for a large one (cap WINDOW records of 256 KiB, acp transcript)', async () => {
      const records = (filler: string): readonly AcpRecord[] => [
        { v: 1, at: at(1), kind: 'user', text: `say ${SECRET}`, seq: 1 },
        {
          v: 1,
          at: at(4),
          kind: 'tool',
          id: 't1',
          title: 'Read a.txt',
          tool: 'read',
          status: 'pending',
          input: `{"p":"${SECRET}"}`,
          seq: 2,
        },
        { v: 1, at: at(5), kind: 'tool-update', id: 't1', status: 'completed', output: `${SECRET} ${filler}`, seq: 3 },
        { v: 1, at: at(9), kind: 'assistant', text: 'ok', seq: 4 },
      ];
      const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
      const old = await fixture({ redaction: standIn(gauges.sync, false), acp: { records: records('x') } });
      const now = await fixture({ redaction: standIn(gauges.sliced, true), acp: { records: records('x') } });
      const before = await (await old.open(key)).harness.transcript.read('f1' as FerretId);
      const opened = await now.open(key);
      const after = await opened.harness.transcript.read(opened.spec.ferret);
      expect(after).toEqual(before);
      expect(JSON.stringify(after)).not.toContain(SECRET);
      expect(JSON.stringify(after)).toContain(MASKED);
      expect(gauges.sliced.sliced).toBeGreaterThan(0);
      const large = await fixture({
        redaction: standIn(gauges.sliced, true),
        acp: { records: records('y'.repeat(256 * 1024)) },
      });
      const heavy = await large.open(key);
      await heavy.harness.transcript.read(heavy.spec.ferret);
      expect(gauges.sliced.big).toBe(0);
      for (const f of [old, now, large]) await f.host.stop();
    }, 60_000);

    test('transcript entries are what a person reads, on seq ids; the cursor works', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const entries = await harness.transcript.read(spec.ferret);
      expect(entries.map(entry => entry.role)).toEqual([
        'user',
        'tool',
        'tool',
        'system',
        'system',
        'system',
        'tool',
        'system',
        'assistant',
        'system',
      ]);
      expect(entries.map(entry => entry.id)).toEqual([
        `t${Date.parse(at(1))}:user+1`,
        's2:tool',
        's3:tool-update',
        's4:permission',
        's5:permission',
        's6:permission',
        's7:app',
        's8:compaction',
        's9:assistant',
        's15:error',
      ]);
      expect(entries[1]).toMatchObject({ text: 'Read a.txt', tools: { calls: ['t1'] }, data: { status: 'pending' } });
      expect(entries[2]).toMatchObject({ text: 'contents', tools: { results: ['t1'] } });
      expect(entries[3]?.text).toBe('Allowed once “Allow once” for: Run ls');
      // An app is shown by its names and size, never its bytes.
      expect(entries[6]).toMatchObject({
        text: 'App from charts: plot',
        data: { app: { server: 'charts', tool: 'plot', sha256: 'a'.repeat(64), bytes: 120 } },
      });
      expect(entries[7]?.text).toBe('Context compacted (auto): 9000 tokens before, 1200 tokens after');
      expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length);
      const second = entries[1] as NonNullable<(typeof entries)[number]>;
      expect((await harness.transcript.read(spec.ferret, second.id, 2)).map(entry => entry.id)).toEqual(
        entries.slice(2, 4).map(entry => entry.id),
      );
      expect(await harness.transcript.read(spec.ferret, 'nope')).toEqual([]);
      expect(await harness.transcript.find(spec.ferret, second.id)).toMatchObject({ text: 'Read a.txt' });
      expect(await harness.transcript.find(spec.ferret, 'nope')).toBeUndefined();
      await f.host.stop();
    });

    test('ids never depend on the window: reading only the newest records gives the same ids to the same entries', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const whole = await harness.transcript.read(spec.ferret);
      const g = await fixture({ acp: { records: RECORDS.slice(8) } });
      const shifted = await (await g.open(key)).harness.transcript.read(spec.ferret);
      const wholeIds = new Map(whole.map(entry => [entry.id, entry.text]));
      expect(shifted.length).toBeGreaterThan(0);
      for (const entry of shifted) expect(wholeIds.get(entry.id)).toBe(entry.text);
      await f.host.stop();
      await g.host.stop();
    });

    test('a record sent twice is one entry, never two', async () => {
      const again = RECORDS[10] as AcpRecord;
      const f = await fixture({ acp: { records: [...RECORDS.slice(0, 11), again, ...RECORDS.slice(11)] } });
      const { harness, spec } = await f.open(key);
      const entries = await harness.transcript.read(spec.ferret);
      expect(entries.filter(entry => entry.role === 'assistant')).toHaveLength(1);
      expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length);
      await f.host.stop();
    });

    test('a record that carries no seq is anchored to the one before it, and a tool without name or status keeps nulls', async () => {
      const f = await fixture({
        acp: {
          records: [
            { v: 1, at: at(1), kind: 'assistant', text: 'one', seq: 4 },
            { v: 1, at: at(2), kind: 'user', text: 'next' },
            { v: 1, at: at(2), kind: 'user', text: 'again' },
            { v: 1, at: at(3), kind: 'tool', id: 't9', seq: 5 },
          ],
        },
      });
      const { harness, spec } = await f.open(key);
      expect((await harness.transcript.read(spec.ferret)).map(entry => entry.id)).toEqual([
        's4:assistant',
        's4:user+1',
        's4:user+2',
        's5:tool',
      ]);
      expect((await harness.transcript.find(spec.ferret, 's5:tool'))?.data).toEqual({
        tool: null,
        status: null,
        input: null,
      });
      await f.host.stop();
    });

    test('follow yields every entry once and stops when aborted', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const abort = new AbortController();
      const seen: string[] = [];
      for await (const entry of harness.transcript.follow(spec.ferret, abort.signal)) {
        seen.push(entry.id);
        if (seen.length === 10) abort.abort();
      }
      expect(new Set(seen).size).toBe(10);
      const waiting = new AbortController();
      const iterator = harness.transcript.follow(spec.ferret, waiting.signal)[Symbol.asyncIterator]();
      for (let index = 0; index < 10; index += 1) await iterator.next();
      const idle = iterator.next();
      await Bun.sleep(5);
      waiting.abort();
      expect((await idle).done).toBe(true);
      const stopped = new AbortController();
      stopped.abort();
      for await (const _ of harness.transcript.follow(spec.ferret, stopped.signal)) throw new Error('read after abort');
      await f.host.stop();
    });

    test('usage counts only calls that reported tokens', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const turns = await harness.usage.turns(spec.ferret);
      expect(turns.map(turn => [turn.inputTokens, turn.outputTokens])).toEqual([
        [11, 7],
        [11, 7],
        [0, 5],
      ]);
      expect(await harness.usage.turns(spec.ferret, turns[2]?.at)).toHaveLength(1);
      expect(await harness.conversations.list()).toEqual([]);
      await f.host.stop();
    });

    test('the tail says what happened and when, never what was said, and the stamp moves with the record', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      const tail = await harness.transcriptTail?.(spec.ferret, 100);
      expect(tail?.kind).toBe('read');
      const records = tail?.kind === 'read' ? tail.records : [];
      expect(records.map(record => record.kind)).toEqual([
        'message',
        'turn',
        'work',
        'work',
        'work',
        'work',
        'work',
        'work',
        'work',
        'compaction',
        'message',
        'usage',
        'usage',
        'usage',
        'usage',
        'turn',
        'error',
      ]);
      expect(JSON.stringify(records)).not.toContain('contents');
      expect(JSON.stringify(records)).not.toContain('say ok');
      expect((await harness.transcriptTail?.(spec.ferret, 2)) ?? {}).toMatchObject({
        records: [{ kind: 'turn' }, { kind: 'error' }],
      });
      const stamp = await harness.transcriptStamp?.(spec.ferret);
      expect(stamp).toEqual({ file: `acp:f1:${SESSION}`, size: RECORDS.length, mtimeMs: Date.parse(at(16)) });
      const grown = await fixture({
        acp: { records: [...RECORDS, { v: 1, at: at(17), kind: 'assistant', text: 'more', seq: 16 }] },
      });
      const later = await (await grown.open(key)).harness.transcriptStamp?.(spec.ferret);
      expect(later?.size).toBe(RECORDS.length + 1);
      expect(later?.mtimeMs).toBeGreaterThan(stamp?.mtimeMs ?? 0);
      await f.host.stop();
    });

    test('a message is handed to the agent’s session; nothing is typed', async () => {
      const f = await fixture();
      const { harness, spec } = await f.open(key);
      expect(await harness.inject?.(spec.ferret, 'hello')).toBe('handed');
      expect(f.acp.sent).toEqual([{ ferret: 'f1', text: 'hello' }]);
      expect(await harness.deliver(spec.ferret, '%1' as never, { id: 'm1', text: 'x' })).toMatchObject({
        status: 'refused',
        id: 'm1',
      });
      expect(harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: true });
      const refused = await fixture({ acp: { send: 'uncertain' } });
      expect(await (await refused.open(key)).harness.inject?.(spec.ferret, 'hello')).toBe('uncertain');
      await f.host.stop();
    });

    test('the reply being written is the ACP runner’s draft, and nothing without a runner', async () => {
      const f = await fixture({ acp: { draft: { block: 7, text: 'Half a rep' } } });
      const { harness, spec } = await f.open(key);
      const signal = new AbortController().signal;
      expect(await harness.replyDraft?.(spec.ferret, signal)).toEqual({ id: 'f1:7', text: 'Half a rep' });
      expect(await (await (await fixture()).open(key)).harness.replyDraft?.(spec.ferret, signal)).toBeUndefined();
      const none = await fixture({ noAcp: true });
      expect(await (await none.open(key)).harness.replyDraft?.(spec.ferret, signal)).toBeUndefined();
      await f.host.stop();
    });

    test('stop goes through the runner it is given', async () => {
      const f = await fixture();
      const { harness, spec, runner } = await f.open(key);
      const started = await harness.start(spec, runner, emptyChildEnvironment());
      if (!started.ok) throw new Error('start refused');
      await harness.stop(spec.ferret, started.value.running.handle, runner, 'now');
      expect(await runner.alive(started.value.running.handle)).toBe(false);
      await f.host.stop();
    });
  });
}

describe('start.decide', () => {
  const input = (extra: Partial<StartDecideInput> = {}): StartDecideInput => ({
    ferret: 'f1' as FerretId,
    name: 'Fern',
    role: 'lead',
    harness: 'ferretry-strict',
    folder: '/work',
    by: 'owner',
    login: 'glm',
    ...extra,
  });

  test('another harness is none of its business', async () => {
    const f = await fixture();
    expect((await f.probe.decide(input({ harness: 'claude-code', login: undefined }))).allow).toBe(true);
    await f.host.stop();
  });

  test('no login is refused in one plain sentence, for both keys', async () => {
    const f = await fixture();
    for (const harness of ['ferretry-free', 'ferretry-strict']) {
      const answer = await f.probe.decide(input({ harness, login: undefined }));
      expect(answer.allow).toBe(false);
      expect(answer.reason).toContain('API key');
    }
    await f.host.stop();
  });

  test('a login that cannot be spent, or planned, is refused with its own sentence', async () => {
    const f = await fixture({ launchRefusal: 'Login x cannot be spent here' });
    expect(await f.probe.decide(input())).toMatchObject({ allow: false, reason: 'Login x cannot be spent here' });
    const g = await fixture({ plan: 'No tool-calling endpoint' });
    expect(await g.probe.decide(input())).toMatchObject({ allow: false, reason: 'No tool-calling endpoint' });
    await f.host.stop();
    await g.host.stop();
  });

  test('Logins answers a Result: its plan is unwrapped, its sentence passed on, a plan that does not parse is refused and a throw is a sentence', async () => {
    const good = await fixture({ plan: ok(PLAN) });
    expect((await good.probe.decide(input())).allow).toBe(true);
    const refused = await fixture({ plan: err('A Claude Pro sign-in cannot be spent here') });
    expect(await refused.probe.decide(input())).toMatchObject({
      allow: false,
      reason: 'A Claude Pro sign-in cannot be spent here',
    });
    const odd = await fixture({ plan: ok({ wire: 'not-a-wire' }) });
    expect(await odd.probe.decide(input())).toMatchObject({
      allow: false,
      reason: 'The Ferretry harness cannot use this login’s provider',
    });
    const none = await fixture({ noLogins: true });
    expect((await none.probe.decide(input())).allow).toBe(false);
    await Promise.all([good, refused, odd, none].map(f => f.host.stop()));
  });

  test('a Logins that throws while planning is refused with the error’s own sentence, or a plain one', async () => {
    for (const [thrown, sentence] of [
      [new Error('the store is locked'), 'the store is locked'],
      ['boom', 'This login cannot be used here'],
    ] as const) {
      const f = await fixture();
      const real = f.logins;
      real.providerPlan = async () => {
        throw thrown;
      };
      expect(await f.probe.decide(input())).toMatchObject({ allow: false, reason: sentence });
      await f.host.stop();
    }
  });

  test('fast mode is refused with the closed code, and a good start is allowed', async () => {
    const f = await fixture();
    expect(await f.probe.decide(input({ fast: true }))).toMatchObject({ allow: false, code: 'unservable_model' });
    expect((await f.probe.decide(input())).allow).toBe(true);
    await f.host.stop();
  });
});

describe('how the questions of a running ferret are met', () => {
  test('the runner is told the setting of now for each of the two, and what Auto says of a call', async () => {
    const f = await fixture({ config: { permissions: { free: 'ask' } } });
    const free = f.acp.asking.get('ferretry-free');
    const strict = f.acp.asking.get('ferretry-strict');
    expect([free?.mode('f1'), strict?.mode('f1')]).toEqual(['ask', 'auto']);
    const says = async (folders: readonly string[]) =>
      await strict?.auto?.('f1', { _meta: metaOf({ auto: { goes: true, folders: [...folders] } }) });
    expect(await says([])).toEqual({ goes: true });
    // Its own helper's folder is no stranger's.
    expect(await says(['/work/b'])).toEqual({ goes: true });
    expect(await says(['/work/c'])).toEqual({ asks: AUTO_RULES['others-work'] });
    await f.host.stop();
  });
});
