import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { definePort, type FerretId, type KernelPorts } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type RunSpec,
  type TailFileHarness,
} from '@ferretry/core-ferrets/contract';
import { FakeRunner, sampleLaunchSpec, emptyChildEnvironment } from '@ferretry/core-ferrets/contract/testing';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import daemon from '../../daemon/index.ts';
import { COPILOT_SESSIONS } from '../../contract/index.ts';

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const ACP_SESSION = '9b1d3c5e-7a2f-4c8d-a1b3-5d7f9e1a3c5b';
const FAKE = new URL('../sit/bin/copilot', import.meta.url).pathname;
const at = (n: number) => `2026-12-18T08:00:0${n}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(3), kind: 'usage', inputTokens: 5, outputTokens: 2 },
];

const Probe = definePort<{ harness(): Harness; kernel(): KernelPorts }>('harness-probe');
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
            harness: () => {
              const harness = ctx.hooks.providers(Harnesses).get('copilot');
              if (harness === undefined) throw new Error('Copilot is not registered');
              return harness;
            },
            kernel: () => ctx.kernel,
          },
        },
      };
    },
  },
);

/** The ACP runner as a harness sees it: `runs: false` is a runner that runs no ferret of this name (a pane ferret's). */
function fakeAcp(options: { session?: string | undefined; runs?: boolean } = {}) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    send: async () => (options.runs === false ? 'unavailable' : 'handed'),
    session: async () => ('session' in options ? options.session : ACP_SESSION),
    records: async (_ferret, limit) => (options.runs === false ? [] : RECORDS.slice(-limit)),
    draft: () => (options.runs === false ? undefined : { id: 'f1:1', text: 'wri' }),
    written: async () => undefined,
    recordFile: async ferret =>
      options.runs === false ? undefined : `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
  };
  return { api, trusted, environment };
}

/** What a runtime file's `channel` key says, by runtime name (a runtime left out has no file, or a file that says nothing). */
type Channels = Readonly<Record<string, 'default' | 'typed' | 'protocol'>>;

async function fixture(
  options: {
    channels?: Channels | Error;
    noRuntimes?: boolean;
    noAcp?: boolean;
    runs?: boolean;
    session?: string | undefined;
    permissionMode?: 'auto' | 'skip';
    /** The applied Live replies plugin switch (`streaming` in the kernel inventory). Default: on. */
    liveReplies?: boolean;
  } = {},
) {
  const acp = fakeAcp({
    ...('session' in options ? { session: options.session } : {}),
    ...(options.runs === undefined ? {} : { runs: options.runs }),
  });
  /** Every Runtimes read the harness makes: only the narrow channel read is allowed. */
  const reads: string[] = [];
  const events = await readFile(new URL('../fixtures/events.jsonl', import.meta.url), 'utf8');
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    clock: fixedClock('2026-12-18T08:00:00Z'),
    pluginInventory: () => [{ id: 'streaming', version: '5.0.0', core: false, on: options.liveReplies ?? true }],
    uses: {
      logins: { launchRefusal: async () => undefined },
      acp: options.noAcp === true ? undefined : acp.api,
      runtimes:
        options.noRuntimes === true
          ? undefined
          : {
              channel: async (id: string) => {
                reads.push(`channel:${id}`);
                if (options.channels instanceof Error) throw options.channels;
                return options.channels?.[id];
              },
              catalog: async () => {
                reads.push('catalog');
                throw new Error('the catalog must not be read');
              },
              tools: async () => {
                reads.push('tools');
                throw new Error('discovery must not run');
              },
            },
    },
    config: {
      'harness-copilot.yaml': {
        binary: FAKE,
        ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
      },
    },
    spawn(_program, args) {
      if (args.includes('--version'))
        return { exitCode: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.121.\n', stderr: '' };
      throw new Error('unexpected command');
    },
  });
  const harness = host.provided(Probe).harness();
  const spec = {
    ...sampleLaunchSpec('copilot'),
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    login: 'token',
    model: 'claude-sonnet-5.5',
  };
  /** A pane ferret: its launch bound a session and the CLI wrote the events file. */
  const seedPane = () => {
    host.state('copilot').plant(COPILOT_SESSIONS, JSON.stringify({ format: 1, session: SESSION }), spec.ferret);
    host.putRoot('agent-homes', `${spec.ferret}/session-state/${SESSION}/events.jsonl`, events);
  };
  return { host, harness, spec, acp, seedPane, reads };
}

/** A launch on a runner of this key, answering the RunSpec it was given. */
async function launched(
  f: Awaited<ReturnType<typeof fixture>>,
  how: 'start' | 'resume',
  key: 'acp' | 'tmux',
  resume?: string,
  spec = f.spec,
  env = emptyChildEnvironment(),
) {
  const runner = new FakeRunner();
  Object.defineProperty(runner, 'key', { value: key });
  let run: RunSpec | undefined;
  const take = (name: 'start' | 'resume') => {
    const original = runner[name].bind(runner);
    runner[name] = (async (given: RunSpec, ...rest: unknown[]) => {
      run = given;
      return await (original as (...a: unknown[]) => unknown)(given, ...rest);
    }) as never;
  };
  take('start');
  take('resume');
  const result =
    how === 'start'
      ? await f.harness.start(spec, runner, env)
      : await f.harness.resume(spec, runner, env, resume as string);
  if (run === undefined) throw new Error('no launch reached the runner');
  return { result, run };
}

describe('Copilot declares a streaming protocol with a normal route', () => {
  test('HarnessFacts.protocol is ACP, streams, and has the pane to fall back to', async () => {
    const f = await fixture();
    expect(f.harness.facts.protocol).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      defaultsTyped: true,
      evidence: 'GitHub Copilot CLI 1.0.121 --acp: 575 chunks over 14.8 s, first 0.06 s (fake BYOK endpoint)',
    });
    await f.host.stop();
  });
});

describe('runnerFor resolves the runtime channel the one way (docs/reply-streaming.md): only an explicit protocol runs ACP', () => {
  const channels: Channels = { live: 'protocol', normal: 'typed', plain: 'default' };
  test.each([
    ['channel: protocol → the ACP runner', 'live', 'acp'],
    ['channel: typed → the pane', 'normal', undefined],
    ['channel: default, Live replies on → STILL the pane (Copilot defaults typed)', 'plain', undefined],
    ['a runtime whose file says nothing → the pane', 'silent', undefined],
    ['a start that names no runtime → the pane', undefined, undefined],
  ] as const)('%s', async (_name, runtime, expected) => {
    const f = await fixture({ channels });
    expect(await f.harness.runnerFor?.(runtime)).toBe(expected);
    await f.host.stop();
  });

  test('the Live replies switch does not move Copilot: default is the pane either way, an explicit protocol is ACP either way', async () => {
    for (const liveReplies of [false, true]) {
      const f = await fixture({ channels, liveReplies });
      expect(await f.harness.runnerFor?.('plain')).toBeUndefined();
      expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
      expect(await f.harness.runnerFor?.('live')).toBe('acp');
      await f.host.stop();
    }
  });

  test('it reads only the one runtime channel: never the catalog, discovery or a login', async () => {
    const f = await fixture({ channels });
    await f.harness.runnerFor?.('live');
    await f.harness.runnerFor?.('normal');
    expect(f.reads).toEqual(['channel:live', 'channel:normal']);
    await f.host.stop();
  });

  test('without Runtimes or the ACP runner it never names acp; a Runtimes that fails is left to Ferrets, which stamps tmux', async () => {
    const noRuntimes = await fixture({ noRuntimes: true });
    expect(await noRuntimes.harness.runnerFor?.('live')).toBeUndefined();
    const noAcp = await fixture({ channels, noAcp: true });
    expect(await noAcp.harness.runnerFor?.('live')).toBeUndefined();
    const broken = await fixture({ channels: new Error('runtimes down') });
    await expect(broken.harness.runnerFor?.('live')).rejects.toThrow('runtimes down');
    await Promise.all([noRuntimes, noAcp, broken].map(f => f.host.stop()));
  });

  test('the static runner is still the pane: only runnerFor can name acp', async () => {
    const f = await fixture({ channels });
    expect(f.harness.runner).toBeUndefined();
    await f.host.stop();
  });
});

describe('a typed launch is today’s, byte for byte', () => {
  test('golden pane argv after the environment prefix, with the ACP runner present and Live replies on', async () => {
    const f = await fixture({ channels: { plain: 'default' } });
    // A `default` Copilot runtime with Live replies on is created on the pane: the runner is none said, and the launch is the pane's.
    expect(await f.harness.runnerFor?.('plain')).toBeUndefined();
    const { result, run } = await launched(f, 'start', 'tmux');
    expect(result.ok).toBe(true);
    const id = result.ok ? result.value.harnessConversation : '';
    const binary = run.command.indexOf(FAKE);
    expect(run.command.slice(binary)).toEqual([
      FAKE,
      `--session-id=${id}`,
      '--no-auto-update',
      '--disable-builtin-mcps',
      '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY',
      '--no-ask-user',
      '--yolo',
      '--model',
      'claude-sonnet-5.5',
    ]);
    expect(run.acp).toBeUndefined();
    expect(run.screenReader).toBeDefined();
    expect(run.execChain).toEqual(['env', 'copilot']);
    expect(f.acp.trusted).toEqual([]);
    await f.host.stop();
  });
});

describe('an ACP launch runs `copilot --acp` on the ACP runner with no pane', () => {
  test('golden argv, the ACP block, the trusted program and names, and the session the runner made', async () => {
    const f = await fixture();
    const { result, run } = await launched(f, 'start', 'acp');
    if (!result.ok) throw new Error('refused');
    const binary = run.command.indexOf(FAKE);
    expect(run.command.slice(binary)).toEqual([
      FAKE,
      '--acp',
      '--no-auto-update',
      '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY',
      '--no-ask-user',
      '--yolo',
      '--model',
      'claude-sonnet-5.5',
    ]);
    expect(run.command[0]).toBe('env');
    expect(run.harness).toBe('copilot');
    expect(run.cwd).toBe(f.spec.folder);
    expect(run.screenReader).toBeUndefined();
    expect(run.execChain).toBeUndefined();
    expect(run.acp).toEqual({
      mcpServers: [],
      resume: 'session/load',
      permissions: 'allow-once',
      runsOn: true,
    });
    expect(f.acp.trusted).toEqual([FAKE]);
    expect(f.acp.environment).toEqual([
      'COPILOT_HOME',
      'HOME',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_STATE_HOME',
      'XDG_CACHE_HOME',
      'TMPDIR',
    ]);
    expect(result.value.harnessConversation).toBe(ACP_SESSION);
    // The pane's session binding is the pane's alone.
    expect(f.host.state('copilot').raw(COPILOT_SESSIONS, f.spec.ferret)).toBeUndefined();
    await f.host.stop();
  });

  test('the login and environment reach it the way they reach the pane: same prefix up to the program, same secret filter', async () => {
    const f = await fixture();
    const pane = (await launched(f, 'start', 'tmux')).run;
    const acp = (await launched(f, 'start', 'acp')).run;
    const prefix = (run: RunSpec) => run.command.slice(0, run.command.indexOf(FAKE));
    expect(prefix(acp)).toEqual(prefix(pane));
    const secret = (run: RunSpec) => run.command.find(word => word.startsWith('--secret-env-vars='));
    expect(secret(acp)).toBeDefined();
    expect(secret(acp)).toBe(secret(pane));
    expect(acp.env).toEqual(pane.env);
    expect(acp.command.join(' ')).not.toMatch(/ghp_|github_pat_|vault/u);
    await f.host.stop();
  });

  test('a bring-your-own-provider login keeps ITS provider variables on this route too, and the key stays out of every tool', async () => {
    const f = await fixture();
    // Only NAMES reach the harness (ChildEnvironment.names); the key's value is never here.
    const provided = Object.freeze({
      names: ['COPILOT_PROVIDER_TYPE', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_API_KEY', 'COPILOT_MODEL'],
    }) as unknown as ReturnType<typeof emptyChildEnvironment>;
    for (const how of ['start', 'resume'] as const) {
      const { run } = await launched(f, how, 'acp', how === 'resume' ? ACP_SESSION : undefined, f.spec, provided);
      const unset = run.command.flatMap((word, index) => (run.command[index - 1] === '-u' ? [word] : []));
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
    }
    // A token login names no provider variable, so every inherited one is unset on this route as on the pane.
    const token = (await launched(f, 'start', 'acp')).run;
    const unset = token.command.flatMap((word, index) => (token.command[index - 1] === '-u' ? [word] : []));
    expect(unset).toContain('COPILOT_PROVIDER_API_KEY');
    await f.host.stop();
  });

  test('a provider-prefixed model id is passed to --acp as the pane takes it', async () => {
    const f = await fixture();
    const { result, run } = await launched(f, 'start', 'acp', undefined, { ...f.spec, model: 'zai/glm-5.2' });
    expect(result.ok).toBe(true);
    expect(run.command.slice(-2)).toEqual(['--model', 'zai/glm-5.2']);
    await f.host.stop();
  });

  test('an auto-mode launch asks a person for every permission and has no --yolo', async () => {
    const f = await fixture({ permissionMode: 'auto' });
    const { run } = await launched(f, 'start', 'acp');
    expect(run.command).not.toContain('--yolo');
    expect(run.acp?.permissions).toBe('ask');
    await f.host.stop();
  });

  test('effort is passed; a resume reopens the recorded session with session/load and records the id given', async () => {
    const f = await fixture();
    const started = await launched(f, 'start', 'acp', undefined, { ...f.spec, effort: 'high' });
    expect(started.run.command.slice(-2)).toEqual(['--effort', 'high']);
    const resumed = await launched(f, 'resume', 'acp', ACP_SESSION);
    expect(resumed.run.acp?.resume).toBe('session/load');
    expect(resumed.result.ok && resumed.result.value.harnessConversation).toBe(ACP_SESSION);
    expect(resumed.run.command).not.toContain('--resume');
    await f.host.stop();
  });

  test('a launch the pane would refuse is refused here the same way, before anything starts', async () => {
    const f = await fixture();
    await expect(launched(f, 'start', 'acp', undefined, { ...f.spec, effort: 'turbo' })).rejects.toThrow('effort');
    await expect(launched(f, 'start', 'acp', undefined, { ...f.spec, model: '--yolo; rm' })).rejects.toThrow('model');
    await expect(launched(f, 'resume', 'acp', '../etc')).rejects.toThrow('valid session');
    await expect(
      launched(f, 'start', 'acp', undefined, { ...f.spec, credential: { kind: 'subscription' } as never }),
    ).rejects.toThrow('subscription');
    await f.host.stop();
  });

  test('no ACP runner, or a Copilot that is not installed, is a refusal and nothing starts', async () => {
    const none = await fixture({ noAcp: true });
    await expect(launched(none, 'start', 'acp')).rejects.toThrow('ACP runner is not available');
    await none.host.stop();
  });

  test('a start whose runner never gave a session still starts, with none recorded', async () => {
    const f = await fixture({ session: undefined });
    const { result } = await launched(f, 'start', 'acp');
    expect(result.ok && 'harnessConversation' in result.value).toBe(false);
    await f.host.stop();
  });
});

describe('reply drafts, transcript and usage follow the ferret’s own route', () => {
  test('an ACP ferret reads the ACP runner: its chunks reach replyDraft, its records the transcript and usage', async () => {
    const f = await fixture();
    const signal = new AbortController().signal;
    expect(await f.harness.replyDraft?.(f.spec.ferret, signal)).toEqual({ id: 'f1:1', text: 'wri' });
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
    expect(await f.harness.conversations.list()).toEqual([]);
    await f.host.stop();
  });

  test('the Tail’s file follows the route too: the runner’s record for an ACP ferret, the session’s own events for a pane, never both', async () => {
    const acp = await fixture();
    expect(await (acp.harness as typeof acp.harness & TailFileHarness).tailFile?.(acp.spec.ferret)).toMatchObject({
      file: `/state/acp/transcripts/${acp.spec.ferret}.0123456789abcdef.jsonl`,
      format: 'acp-v1',
    });
    await acp.host.stop();
    const pane = await fixture({ runs: false });
    pane.seedPane();
    const named = await (pane.harness as typeof pane.harness & TailFileHarness).tailFile?.(pane.spec.ferret);
    expect(named?.file).toEndWith('/events.jsonl');
    expect(named?.format).toBeUndefined();
    await pane.host.stop();
  });

  test('a pane ferret keeps the pane’s readers even when the ACP runner is there and runs nothing of it', async () => {
    const f = await fixture({ runs: false });
    f.seedPane();
    const signal = new AbortController().signal;
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.id)).toEqual(['e2', 'e3', 'e5', 'e7']);
    const [first] = await f.harness.transcript.read(f.spec.ferret);
    expect(await f.harness.transcript.find(f.spec.ferret, first?.id ?? '')).toEqual(first);
    const stop = new AbortController();
    const followed: string[] = [];
    for await (const entry of f.harness.transcript.follow(f.spec.ferret, stop.signal)) {
      followed.push(entry.id);
      stop.abort();
    }
    expect(followed).toEqual([first?.id as string]);
    expect((await f.harness.usage.turns(f.spec.ferret)).length).toBeGreaterThan(0);
    expect(await f.harness.replyDraft?.(f.spec.ferret, signal)).toBeUndefined();
    expect((await f.harness.conversations.list()).length).toBeGreaterThan(0);
    expect(await f.harness.hasConversation?.(f.spec, SESSION)).toBe(true);
    await f.host.stop();
  });

  test('with no ACP runner at all the pane’s readers answer as they always did, a stranger included', async () => {
    const f = await fixture({ noAcp: true });
    await expect(f.harness.transcript.read('other' as FerretId)).rejects.toThrow('no proved session');
    await f.host.stop();
  });
});
