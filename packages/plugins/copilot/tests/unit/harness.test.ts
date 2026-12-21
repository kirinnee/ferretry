import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { definePort, type FerretId, type KernelPorts, type Redaction } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  EnvironmentLoginTemplateSchema,
  LoginFileSchema,
  ModelCatalogSourcesSchema,
} from '@ferretry/plugin-logins/contract';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type TailFileHarness,
  type StartDecideInput,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import {
  FakeRunner,
  sampleLaunchSpec,
  emptyChildEnvironment,
  harnessConformance,
} from '@ferretry/core-ferrets/contract/testing';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import daemon from '../../daemon/index.ts';
import { COPILOT_CONFIG, COPILOT_SESSIONS } from '../../contract/index.ts';

/** The logins the models cases read, as the login files a person writes. */
const LOGINS = new Map(
  Object.entries({
    token: {
      harness: 'codex',
      store: 'environment',
      preset: 'github-copilot-api-key',
      env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
    },
    // The owner's own provider: a z.ai login with a `copilot:` half. Its models are its preset's catalog's Copilot models.
    zai: {
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      copilot: { env: { COPILOT_PROVIDER_API_KEY: '${secret:ZAI_API_KEY}' } },
    },
    // The same provider with the owner's own model written in the login: it is the default.
    'zai-flash': {
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      copilot: { env: { COPILOT_MODEL: 'glm-5.3-flash' } },
    },
    // A provider no preset knows: the model the login names is the one model it offers, a provider/model id as it is written.
    custom: {
      harness: 'claude-code',
      store: 'environment',
      copilot: { env: { COPILOT_PROVIDER_BASE_URL: 'https://llm.example/v1', COPILOT_MODEL: 'acme/my-model' } },
    },
    // …and one that names none offers nothing to choose from.
    'custom-bare': {
      harness: 'claude-code',
      store: 'environment',
      copilot: { env: { COPILOT_PROVIDER_BASE_URL: 'https://llm.example/v1' } },
    },
  }).map(([id, file]) => [id, LoginFileSchema.parse(file)] as const),
);

/** What `LoginsApi.environmentTemplates` answers for them (`environmentTemplates`): the file's half, as written, under its id. */
const TEMPLATES = [...LOGINS].map(([id, file]) =>
  EnvironmentLoginTemplateSchema.parse({
    kind: 'templates',
    id,
    harness: file.harness,
    ...(file.env === undefined ? {} : { env: file.env }),
    ...(file.preset === undefined ? {} : { preset: file.preset }),
    ...(file.copilot === undefined ? {} : { copilot: file.copilot }),
  }),
);

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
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
              const harness = ctx.hooks.providers(Harnesses).get('copilot');
              if (harness === undefined) throw new Error('Copilot is not registered');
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

async function fixture(
  options: { version?: string; subscription?: boolean; missing?: boolean; redaction?: Redaction } = {},
) {
  const calls: { program: string; args: readonly string[]; env: unknown; sealed?: boolean }[] = [];
  const events = await readFile(new URL('../fixtures/events.jsonl', import.meta.url), 'utf8');
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    clock: fixedClock('2026-11-28T08:00:00Z'),
    uses: {
      logins: {
        // The wire shape Logins projects for a login file (its own test pins the projection: profile-templates.test.ts); each is
        // parsed by the contract's schema, so a stand-in cannot answer a shape the real projection would not.
        environmentTemplates: async () => TEMPLATES,
        modelSources: async () =>
          ModelCatalogSourcesSchema.parse({
            catalogs: {
              'github-copilot': {
                id: 'github-copilot',
                origin: 'file',
                label: 'GitHub Copilot',
                docs: 'https://docs.github.com/copilot',
                verified: '2026-11-28',
                copilot: {
                  models: [
                    {
                      id: 'claude-sonnet-5.5',
                      label: 'Claude Sonnet 5.5',
                      tier: 'balanced',
                      reasoning: true,
                      default: true,
                    },
                    { id: 'gpt-6-luna', label: 'GPT-6 Luna', tier: 'fast' },
                  ],
                },
              },
              zai: {
                id: 'zai',
                origin: 'file',
                label: 'GLM / Z.ai',
                docs: 'https://docs.z.ai',
                verified: '2026-12-17',
                copilot: {
                  models: [
                    { id: 'glm-5.4', label: 'GLM-5.4', tier: 'best', default: true },
                    { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', tier: 'fast' },
                  ],
                },
              },
            },
            presets: [
              { id: 'github-copilot-api-key', catalog: 'github-copilot', variables: {} },
              { id: 'zai-glm', catalog: 'zai', variables: {} },
            ],
          }),
        launchRefusal: async () => (options.subscription ? 'Login subscription cannot be spent by copilot' : undefined),
      },
    },
    config: { 'harness-copilot.yaml': { binary: '/fake/copilot' } },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env, sealed: spawnOptions?.sealed });
      if (options.missing) throw Object.assign(new Error('synthetic missing executable'), { code: 'ENOENT' });
      if (args.includes('--version'))
        return {
          exitCode: 0,
          signal: null,
          stdout: `GitHub Copilot CLI ${options.version ?? '1.0.114'}.\n`,
          stderr: '',
        };
      throw new Error('unexpected command');
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const spec = {
    ...sampleLaunchSpec('copilot'),
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    login: 'token',
    model: 'claude-sonnet-5.5',
  };
  /** The session a launch bound for this ferret, and its events file planted as the CLI would write it. */
  const seed = (session = SESSION, body = events) => {
    host.state('copilot').plant(COPILOT_SESSIONS, JSON.stringify({ format: 1, session }), spec.ferret);
    host.putRoot('agent-homes', `${spec.ferret}/session-state/${session}/events.jsonl`, body);
  };
  return { host, probe, harness, spec, calls, seed, runner: new FakeRunner() };
}

harnessConformance('registered GitHub Copilot', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

describe('CORE-4c-3: Copilot masks a session through textAsync', () => {
  const message = (id: string, text: string) =>
    `${JSON.stringify({ id, type: 'user.message', timestamp: '2026-11-28T08:00:01.000Z', data: { content: text } })}\n`;
  test('the transcript equals the sync text’s answer with a planted secret, and never asks the sync text for a large one (cap: 64 MiB events file, session-store.ts)', async () => {
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const old = await fixture({ redaction: standIn(gauges.sync, false) });
    const now = await fixture({ redaction: standIn(gauges.sliced, true) });
    const body =
      (await readFile(new URL('../fixtures/events.jsonl', import.meta.url), 'utf8')) +
      message('e99', `key ${SECRET} end`);
    old.seed(SESSION, body);
    now.seed(SESSION, body);
    const before = await old.harness.transcript.read(old.spec.ferret);
    const after = await now.harness.transcript.read(now.spec.ferret);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain(SECRET);
    expect(JSON.stringify(after)).toContain(MASKED);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);
    old.seed(SESSION, message('e1', `${SECRET} ${'y'.repeat(100 * 1024)}`));
    now.seed(SESSION, message('e1', `${SECRET} ${'y'.repeat(100 * 1024)}`));
    expect(await now.harness.transcript.read(now.spec.ferret)).toEqual(
      await old.harness.transcript.read(old.spec.ferret),
    );
    expect(gauges.sliced.big).toBe(0);
    for (const f of [old, now]) await f.host.stop();
  }, 60_000);
});

describe('Copilot private launches', () => {
  test('a removed configured binary returns the install sentence and never starts a pane', async () => {
    const f = await fixture({ missing: true });
    try {
      expect(await f.harness.discover()).toEqual({
        found: false,
        reason: 'Install the GitHub Copilot CLI (@github/copilot)',
      });
      // A direct launch says the same sentence a named runtime does, not "runner unavailable".
      await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toMatchObject({
        name: 'LaunchRefusal',
        message: 'Install the GitHub Copilot CLI (@github/copilot)',
      });
      await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), SESSION)).rejects.toMatchObject({
        message: 'Install the GitHub Copilot CLI (@github/copilot)',
      });
      expect(f.runner.starts).toBe(0);
    } finally {
      await f.host.stop();
    }
  });
  test('it says it stages a relaunch, refuses an Anthropic subscription word for word and accepts only the token login', async () => {
    const f = await fixture();
    expect(f.harness.stagesRelaunch).toBe(true);
    expect(f.harness.subscriptionRefusal).toBe(
      'GitHub Copilot refuses Anthropic subscription credentials; choose a GitHub Copilot token login',
    );
    expect(f.harness.accepts).toEqual(['api-key']);
    await f.host.stop();
  });

  test('the descriptor exposes private home names, the CLI version and the catalog copilot half with efforts for reasoning models', async () => {
    const f = await fixture();
    const runtime = f.harness.runtime;
    if (runtime === undefined) throw new Error('the registered Copilot harness has no runtime descriptor');
    expect(runtime.binary).toBe('/fake/copilot');
    expect(runtime.homeEnv).toMatchObject({ COPILOT_HOME: '.', HOME: 'home', TMPDIR: 'tmp' });
    expect(await runtime.detect()).toMatchObject({ found: true, version: '1.0.114' });
    expect(await runtime.models('token')).toEqual({
      choices: [
        {
          id: 'claude-sonnet-5.5',
          label: 'Claude Sonnet 5.5',
          reasoning: true,
          variants: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
      ],
      default: 'claude-sonnet-5.5',
    });
    expect(await runtime.models('missing')).toEqual({ choices: [] });
    await f.host.stop();
  });

  test('a login on the owner’s own provider lists its preset’s models, not “no models available”', async () => {
    const f = await fixture();
    const runtime = f.harness.runtime;
    if (runtime === undefined) throw new Error('the registered Copilot harness has no runtime descriptor');
    expect(await runtime.models('zai')).toEqual({
      choices: [
        { id: 'glm-5.4', label: 'GLM-5.4' },
        { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash' },
      ],
      default: 'glm-5.4',
    });
    // The model the login itself names is the default when its catalog lists it.
    expect((await runtime.models('zai-flash')).default).toBe('glm-5.3-flash');
    // A provider with no preset offers the one model its login names, and none when it names none.
    expect(await runtime.models('custom')).toEqual({
      choices: [{ id: 'acme/my-model', label: 'acme/my-model' }],
      default: 'acme/my-model',
    });
    expect(await runtime.models('custom-bare')).toEqual({ choices: [] });
    await f.host.stop();
  });

  test('an old or missing CLI is unavailable and nothing starts', async () => {
    const f = await fixture({ version: 'not-a-version' });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toMatchObject({
      name: 'LaunchRefusal',
    });
    expect(f.runner.starts).toBe(0);
  });

  test('writes instructions, skills folder and MCP servers only in the ferret home, and the next prepare drops them', async () => {
    const f = await fixture();
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'instruction', id: 'test', text: 'Finish the task.' },
        { kind: 'mcp', name: 'local', config: { command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } } },
        { kind: 'mcp', name: 'remote', config: { type: 'http', url: 'http://127.0.0.1:7488/mcp' } },
      ],
    });
    const config = JSON.parse(f.host.rootText('agent-homes', 'f1/mcp-config.json') ?? 'null');
    expect(config).toEqual({
      mcpServers: {
        local: { type: 'local', command: 'bun', args: ['server.ts'], tools: ['*'], env: { TEST: 'yes' } },
        remote: { type: 'http', url: 'http://127.0.0.1:7488/mcp', tools: ['*'] },
      },
    });
    expect(f.host.rootText('agent-homes', 'f1/copilot-instructions.md')).toContain('Finish the task.');
    await f.harness.prepareHome(f.spec);
    expect(f.host.rootText('agent-homes', 'f1/copilot-instructions.md')).not.toContain('Finish the task.');
    await expect(
      f.harness.prepareHome({ ...f.spec, parts: [{ kind: 'mcp', name: 'broken', config: { command: 42 } }] }),
    ).rejects.toThrow('unsupported MCP command');
    expect(f.runner.starts).toBe(0);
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
    expect(JSON.parse(f.host.rootText('agent-homes', 'f1/mcp-config.json') ?? 'null')).toMatchObject({
      mcpServers: {
        aws: { type: 'local', command: 'aws-mcp', args: [], tools: ['*'] },
        docs: { type: 'http', url: 'https://docs.example.test/mcp', tools: ['*'] },
        ferretry: { type: 'local', command: 'fy', args: ['mcp', 'serve'], tools: ['*'] },
      },
    });
    const written = JSON.parse(f.host.rootText('agent-homes', 'f1/mcp-config.json') ?? 'null');
    // Nothing else: no repository server that nobody approved, and no other name.
    expect(Object.keys(written.mcpServers ?? written.mcp.servers)).toEqual(['aws', 'docs', 'ferretry']);
    // The catalog never copies a Vault reference into the file: the launch is refused rather than written partly.
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow(
      'A Copilot MCP server "vaulted" names a Vault secret in a place Copilot cannot read it from. In this ferret’s Info › Context › MCP, turn "This ferret" off for "vaulted", then try again.',
    );
    await f.host.stop();
  });
  test('the folder is never pre-trusted: no config.json is made and the CLI’s own file is left as it is (owner rule A703)', async () => {
    const f = await fixture();
    // Repository hooks and settings stay off until the owner approves them; Copilot is not in that gate yet, so a start
    // that opens on "Confirm folder trust" is a person's to answer (docs/harness-dialogs.md).
    const result = await f.harness.prepareHome(f.spec);
    expect(f.host.rootText('agent-homes', 'f1/config.json')).toBeUndefined();
    expect(result.files.map(String).some(file => file.endsWith('/config.json'))).toBe(false);
    const cliOwned = JSON.stringify({ model: 'gpt-6', trustedFolders: ['/other'] });
    f.host.putRoot('agent-homes', 'f1/config.json', cliOwned);
    await f.harness.prepareHome(f.spec);
    expect(f.host.rootText('agent-homes', 'f1/config.json')).toBe(cliOwned);
    await f.host.stop();
  });

  test('start names its session, skips prompts, isolates COPILOT_HOME and never unsets the Vault token', async () => {
    const f = await fixture();
    let run: RunSpec | undefined;
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      run = spec;
      return start(spec);
    };
    const launched = await f.harness.start({ ...f.spec, effort: 'high' }, f.runner, emptyChildEnvironment());
    expect(launched.ok).toBe(true);
    if (!launched.ok || run === undefined) throw new Error('launch did not run');
    const id = launched.value.harnessConversation;
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(run.harness).toBe('copilot');
    expect(run.command).toContain(`--session-id=${id}`);
    for (const flag of [
      '--yolo',
      '--no-ask-user',
      '--no-auto-update',
      '--disable-builtin-mcps',
      '--effort',
      'high',
      '--model',
      'claude-sonnet-5.5',
    ])
      expect(run.command).toContain(flag);
    expect(run.command).toContain(`COPILOT_HOME=${f.spec.home}`);
    expect(run.command).toContain(`HOME=${f.spec.home}/home`);
    expect(run.command[run.command.indexOf('GH_TOKEN') - 1]).toBe('-u');
    expect(run.command).not.toContain('COPILOT_GITHUB_TOKEN');
    expect(run.command.slice(-8).join(' ')).not.toMatch(/ghp_|github_pat_/u);
    expect(JSON.parse(f.host.state('copilot').raw(COPILOT_SESSIONS, f.spec.ferret) ?? 'null')).toEqual({
      format: 1,
      session: id,
    });
  });

  test('a launch with a provider login keeps ITS provider variables, strips every other, and hides the provider key from tools', async () => {
    const f = await fixture();
    let run: RunSpec | undefined;
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      run = spec;
      return start(spec);
    };
    // Only NAMES reach the harness (ChildEnvironment.names): the key's value is never here.
    const provided = Object.freeze({
      names: ['COPILOT_PROVIDER_TYPE', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_API_KEY', 'COPILOT_MODEL'],
    }) as unknown as Parameters<typeof f.harness.start>[2];
    expect((await f.harness.start(f.spec, f.runner, provided)).ok).toBe(true);
    if (run === undefined) throw new Error('launch did not run');
    const unset = run.command.flatMap((word, index) => (run?.command[index - 1] === '-u' ? [word] : []));
    for (const name of [
      'COPILOT_PROVIDER_TYPE',
      'COPILOT_PROVIDER_BASE_URL',
      'COPILOT_PROVIDER_API_KEY',
      'COPILOT_MODEL',
    ])
      expect(unset).not.toContain(name);
    expect(unset).toContain('COPILOT_PROVIDERS_CONFIG');
    expect(run.command).toContain('--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY');
    expect(run.env).toBe(provided);
  });

  test('a launch with no provider login unsets every inherited provider variable', async () => {
    const f = await fixture();
    let run: RunSpec | undefined;
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      run = spec;
      return start(spec);
    };
    expect((await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).ok).toBe(true);
    const unset = (run?.command ?? []).flatMap((word, index) => (run?.command[index - 1] === '-u' ? [word] : []));
    for (const name of [
      'COPILOT_PROVIDER_TYPE',
      'COPILOT_PROVIDER_BASE_URL',
      'COPILOT_PROVIDER_API_KEY',
      'COPILOT_MODEL',
    ])
      expect(unset).toContain(name);
  });

  test('resume names the session with --resume and only a real session id', async () => {
    const f = await fixture();
    let run: RunSpec | undefined;
    const resume = f.runner.resume.bind(f.runner);
    f.runner.resume = async spec => {
      run = spec;
      return resume(spec);
    };
    expect((await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), SESSION)).ok).toBe(true);
    expect(run?.command).toContain(`--resume=${SESSION}`);
    expect(run?.command.join(' ')).not.toContain('--session-id');
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '../etc')).rejects.toThrow(
      'valid session',
    );
    await expect(f.harness.start({ ...f.spec, effort: 'turbo' }, f.runner, emptyChildEnvironment())).rejects.toThrow(
      'effort',
    );
    await expect(
      f.harness.start({ ...f.spec, model: '--yolo; rm' }, f.runner, emptyChildEnvironment()),
    ).rejects.toThrow('model');
  });

  test('hasConversation is proved from the events file in the ferret home: true when there, false when absent', async () => {
    const f = await fixture();
    expect(await f.harness.hasConversation?.(f.spec, SESSION)).toBe(false);
    f.seed();
    expect(await f.harness.hasConversation?.(f.spec, SESSION)).toBe(true);
    expect(await f.harness.hasConversation?.(f.spec, 'not-a-session')).toBeUndefined();
  });

  test('tailFile names the bound session’s events file for the Tail’s roster, and nothing for a ferret that has none', async () => {
    const f = await fixture();
    const harness = f.harness as typeof f.harness & TailFileHarness;
    expect(await harness.tailFile?.(f.spec.ferret)).toBeUndefined();
    f.seed();
    const named = await harness.tailFile?.(f.spec.ferret);
    expect(named?.file).toEndWith(`/session-state/${SESSION}/events.jsonl`);
  });

  test('it offers NO transcriptStamp or transcriptTail: today’s live readout keeps deciding a Copilot ferret from its pane alone', async () => {
    const f = await fixture();
    f.seed();
    expect(f.harness.transcriptStamp).toBeUndefined();
    expect(f.harness.transcriptTail).toBeUndefined();
  });

  test("transcript, usage and conversations come from the bound session's events.jsonl", async () => {
    const f = await fixture();
    f.seed();
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.id)).toEqual(['e2', 'e3', 'e5', 'e7']);
    expect((await f.harness.transcript.read(f.spec.ferret, 'e3', 1)).map(entry => entry.id)).toEqual(['e5']);
    expect((await f.harness.transcript.find(f.spec.ferret, 'e7'))?.text).toBe('Two files: a.txt and b.txt.');
    expect(await f.harness.usage.turns(f.spec.ferret)).toHaveLength(2);
    expect(await f.harness.conversations.list()).toMatchObject([
      { id: SESSION, title: 'List files', folder: '/work/project' },
    ]);
    expect(await f.harness.conversations.list('/elsewhere' as never)).toEqual([]);
    expect(f.calls.filter(call => !call.args.includes('--version'))).toEqual([]);
  });

  test('replyDraft is offered, reads the deltas after the last block end from the proved events file, and ends with the final message', async () => {
    const f = await fixture({ redaction: standIn({ big: 0, sliced: 0 }, true) });
    const signal = new AbortController().signal;
    expect(f.harness.replyDraft).toBeDefined();
    // Nothing proved yet: a refusal the daemon reads as "no draft".
    await expect(f.harness.replyDraft?.(f.spec.ferret, signal)).rejects.toThrow('no proved session');
    f.seed();
    // The fixture's only delta is followed by its final message: nothing is in flight.
    expect(await f.harness.replyDraft?.(f.spec.ferret, signal)).toBeUndefined();
    const line = (id: string, type: string, data: unknown) =>
      JSON.stringify({ id, type, timestamp: '2026-11-28T08:00:07.000Z', data });
    f.seed(
      SESSION,
      [
        line('u', 'user.message', { content: 'go' }),
        line('d1', 'assistant.message_delta', { deltaContent: 'Two ' }),
        line('d2', 'assistant.message_delta', { deltaContent: `files ${SECRET}` }),
      ].join('\n'),
    );
    expect(await f.harness.replyDraft?.(f.spec.ferret, signal)).toEqual({ id: 'd1', text: `Two files ${MASKED}` });
    expect(f.calls.filter(call => !call.args.includes('--version'))).toEqual([]);
    await f.host.stop();
  });

  test("a ferret with no proved session reads nothing and another ferret's session is never reached", async () => {
    const f = await fixture();
    f.seed();
    await expect(f.harness.transcript.read('other' as FerretId)).rejects.toThrow('no proved session');
  });

  test('a subscription credential and a login the Vault would refuse are named refusals before any spawn', async () => {
    const f = await fixture({ subscription: true });
    const answer = await f.probe.decide({
      ferret: f.spec.ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'copilot',
      login: 'subscription',
      folder: '/work',
      by: 'owner',
    });
    expect(answer.allow).toBe(false);
    expect(answer.reason).toContain('cannot be spent');
    expect(
      (
        await f.probe.decide({
          ferret: f.spec.ferret,
          name: 'F',
          role: 'lead',
          harness: 'copilot',
          folder: '/work',
          by: 'owner',
        })
      ).reason,
    ).toContain('your own provider key');
    expect(
      (
        await f.probe.decide({
          ferret: f.spec.ferret,
          name: 'F',
          role: 'lead',
          harness: 'copilot',
          login: 'x',
          fast: true,
          folder: '/work',
          by: 'owner',
        })
      ).allow,
    ).toBe(false);
    expect(f.calls).toEqual([]);
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow('subscription');
  });

  test('prompting stays on in auto mode; loosening mode or binary is held', async () => {
    expect(COPILOT_CONFIG.loosens({ permissionMode: 'auto' }, { permissionMode: 'skip' })).toHaveLength(1);
    expect(COPILOT_CONFIG.loosens({ permissionMode: 'skip' }, { permissionMode: 'auto' })).toHaveLength(0);
    expect(
      COPILOT_CONFIG.loosens({ permissionMode: 'skip' }, { permissionMode: 'skip', binary: '/other' }),
    ).toHaveLength(1);
    const f = await fixture();
    f.host.setConfig('harness-copilot.yaml', { binary: '/fake/copilot', permissionMode: 'auto' });
    let argv: readonly string[] = [];
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      argv = spec.command;
      return start(spec);
    };
    await f.harness.start(f.spec, f.runner, emptyChildEnvironment());
    expect(argv).not.toContain('--yolo');
    expect(argv).toContain('--no-ask-user');
  });
});

describe('what the harness reserves for the login, and the models it names', () => {
  test('it tells Ferrets that provider variables are the login’s alone, and that nothing else is', async () => {
    const f = await fixture();
    expect(f.harness.loginOwnedEnv?.('COPILOT_PROVIDER_BEARER_TOKEN')).toBe(true);
    expect(f.harness.loginOwnedEnv?.('COPILOT_MODEL')).toBe(true);
    expect(f.harness.loginOwnedEnv?.('COPILOT_GITHUB_TOKEN')).toBe(false);
  });

  test('a provider/model id as a provider writes it is launched; a flag or a space is still refused', async () => {
    const f = await fixture();
    let run: RunSpec | undefined;
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      run = spec;
      return start(spec);
    };
    expect((await f.harness.start({ ...f.spec, model: 'zai/glm-5.4' }, f.runner, emptyChildEnvironment())).ok).toBe(
      true,
    );
    expect(run?.command).toContain('zai/glm-5.4');
    for (const model of ['--yolo', 'a b', '/abs', 'a;b'])
      await expect(f.harness.start({ ...f.spec, model }, f.runner, emptyChildEnvironment())).rejects.toThrow('model');
  });
});
