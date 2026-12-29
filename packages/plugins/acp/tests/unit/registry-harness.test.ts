import { describe, expect, test } from 'bun:test';
import type { LaunchSpec, Runner, RunSpec, RunningFerret, TailFileHarness } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, fenced, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { err, instantFromEpochMs, ok, type JsonValue } from '@ferretry/std';
import type { AcpApi } from '../../contract/index.ts';
import { AcpHarnessEntrySchema } from '../../contract/harness-entry.ts';
import { acpHarness, type AcpHarnessDeps } from '../../daemon/lib/harness.ts';
import type { AcpHarnessQuirk } from '../../contract/harness-quirks.ts';
import { registryAcpMcp } from '../../daemon/lib/harness-mcp.ts';

const entry = AcpHarnessEntrySchema.parse({
  key: 'new-agent',
  title: 'New Agent',
  version: '1.2.3',
  command: ['agent', '--stdio'],
});
const spec = sampleLaunchSpec(`acp:${entry.key}`);
const env = emptyChildEnvironment();
const running = { handle: 'acp:f1:test', startedAt: instantFromEpochMs(0) } as RunningFerret;

function fixture(overrides: Partial<AcpHarnessDeps> = {}, input = entry) {
  const launches: RunSpec[] = [];
  const registrations: unknown[] = [];
  const prepared: LaunchSpec[] = [];
  const resumed: string[] = [];
  const stops: unknown[] = [];
  const sent: unknown[] = [];
  const sentIds: (string | undefined)[] = [];
  const names: unknown[] = [];
  const port = {
    trustEnvironment: (value: readonly string[]) => names.push(value),
    session: async () => 'session-1',
    send: async (ferret: string, text: string, sendId?: string) => {
      sent.push([ferret, text]);
      sentIds.push(sendId);
      return 'handed';
    },
    draft: () => ({ id: 'draft-1', text: 'writing' }),
    written: async () => undefined,
    recordFile: async (ferret: string) => `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
  } as unknown as AcpApi;
  const deps: AcpHarnessDeps = {
    homeFor: async () => spec.home,
    prepareHome: async value => {
      prepared.push(value);
      return { files: [], args: [] };
    },
    transcript: {} as AcpHarnessDeps['transcript'],
    usage: {} as AcpHarnessDeps['usage'],
    acp: () => port,
    locate: async () => '/opt/agent',
    commands: {
      registerLaunch: value => {
        registrations.push(value);
      },
      unregisterLaunch() {},
    },
    approved: () => true,
    quirks: new Map(),
    mcp: registryAcpMcp,
    ...overrides,
  };
  const runner = {
    key: 'acp',
    start: async (value: RunSpec) => {
      launches.push(value);
      return ok(running);
    },
    resume: async (value: RunSpec, session: string) => {
      launches.push(value);
      resumed.push(session);
      return ok(running);
    },
    stop: async (...args: unknown[]) => {
      stops.push(args);
    },
  } as unknown as Runner;
  return {
    subject: acpHarness(input, deps),
    deps,
    runner,
    launches,
    registrations,
    prepared,
    resumed,
    stops,
    sent,
    sentIds,
    names,
  };
}

describe('a standard ACP harness from registry data', () => {
  test('names the runner’s record file, in the plain ACP format, for the Tail', async () => {
    const { subject } = fixture();
    expect(await (subject as typeof subject & TailFileHarness).tailFile?.('f1' as never)).toMatchObject({
      file: '/state/acp/transcripts/f1.0123456789abcdef.jsonl',
      format: 'acp-v1',
    });
    const none = fixture({ acp: () => undefined });
    expect(await (none.subject as typeof subject & TailFileHarness).tailFile?.('f1' as never)).toBeUndefined();
  });

  test('rechecks current approval at start, resume, and after home preparation', async () => {
    let approved = true;
    const f = fixture({ approved: () => approved });
    expect(f.subject.key).toBe('acp:new-agent');
    approved = false;
    await expect(f.subject.start(spec, f.runner, env)).rejects.toThrow('no longer approved');
    await expect(f.subject.resume(spec, f.runner, env, 'old-session')).rejects.toThrow('no longer approved');
    expect(f.registrations).toEqual([]);
    let unregistered = '';
    const changed = fixture({
      approved: () => approved,
      prepareHome: async () => {
        approved = false;
        return { files: [], args: [] };
      },
      commands: {
        registerLaunch() {},
        unregisterLaunch: (key, ferret) => {
          unregistered = `${key}/${ferret}`;
        },
      },
    });
    approved = true;
    await expect(changed.subject.start(spec, changed.runner, env)).rejects.toThrow('no longer approved');
    expect(unregistered).toBe('');
    expect(changed.launches).toEqual([]);
  });
  test('discovers without spawning, launches exactly the approved argv, and uses a private environment', async () => {
    const f = fixture();
    expect(await f.subject.discover()).toEqual({
      found: true,
      binary: '/opt/agent',
      version: '1.2.3',
      source: 'configured',
    });
    expect(f.launches).toEqual([]);
    expect(await f.subject.start({ ...spec, model: 'chosen', effort: 'high' }, f.runner, env)).toEqual(
      ok({ running, harnessConversation: 'session-1' }),
    );
    expect(f.registrations).toHaveLength(1);
    expect(f.registrations[0]).toMatchObject({
      harness: 'acp:new-agent',
      ferret: spec.ferret,
      program: 'env',
      cwd: spec.folder,
      env,
    });
    const launched = f.launches[0];
    if (launched === undefined) throw new Error('launch missing');
    expect((f.registrations[0] as { args: readonly string[] }).args).toEqual(launched.command.slice(1));
    expect(f.launches[0]).toMatchObject({
      harness: `acp:${entry.key}`,
      cwd: spec.folder,
      env,
      acp: {
        mcpServers: [],
        resume: 'session/resume',
        permissions: 'ask',
        config: { model: 'chosen', reasoning_effort: 'high' },
      },
    });
    expect(f.launches[0]?.command).toEqual([
      'env',
      `HOME=${spec.home}`,
      `XDG_CONFIG_HOME=${spec.home}/config`,
      `XDG_DATA_HOME=${spec.home}/data`,
      `XDG_STATE_HOME=${spec.home}/state`,
      `XDG_CACHE_HOME=${spec.home}/cache`,
      `TMPDIR=${spec.home}/tmp`,
      '/opt/agent',
      '--stdio',
    ]);
    expect(f.prepared).toHaveLength(1);
    expect(f.names).toHaveLength(0);
    expect(f.subject.facts).toMatchObject({ displayName: 'New Agent', transcriptFormat: 'acp-v1' });
  });

  test('resumes through the runner, sends through ACP, and stops only its own ferret', async () => {
    const f = fixture();
    expect(await f.subject.resume(spec, f.runner, env, 'old-session')).toEqual(
      ok({ running, harnessConversation: 'old-session' }),
    );
    expect(f.resumed).toEqual(['old-session']);
    expect(f.launches[0]?.acp?.config).toEqual({});
    expect(await f.subject.inject?.(spec.ferret, 'hello')).toBe('handed');
    expect(f.sent).toEqual([[spec.ferret, 'hello']]);
    // The send id of a message goes to ACP with it, and none where none came.
    expect(await f.subject.inject?.(spec.ferret, 'again', 'send-7')).toBe('handed');
    expect(f.sentIds).toEqual([undefined, 'send-7']);
    f.sent.splice(1);
    expect(await f.subject.replyDraft?.(spec.ferret, new AbortController().signal)).toEqual({
      id: 'draft-1',
      text: 'writing',
    });
    await f.subject.stop(spec.ferret, running.handle, f.runner, 'now');
    expect(f.stops).toEqual([[running.handle, 'now', spec.ferret]]);
    expect(await f.subject.deliver(spec.ferret, running.handle, { id: 'message-1', text: 'hello' })).toMatchObject({
      status: 'refused',
      id: 'message-1',
    });
    expect(await f.subject.conversations.list()).toEqual([]);
  });

  test('an unavailable program is reported and never launched', async () => {
    const f = fixture({ locate: async () => undefined });
    expect(await f.subject.discover()).toEqual({
      found: false,
      reason: 'The registry ACP harness program could not be found',
    });
    expect(await f.subject.start(spec, f.runner, env)).toEqual(err('unavailable'));
    expect(f.registrations).toEqual([]);
    expect(f.launches).toEqual([]);
  });

  test.each([
    { harness: 'other-agent' },
    { credential: {} },
    { credentialFiles: { login: {} } },
    { home: fenced('/other/home') },
  ])('refuses an invalid launch before registering or spawning %j', async change => {
    const f = fixture();
    await expect(f.subject.start({ ...spec, ...change } as LaunchSpec, f.runner, env)).rejects.toBeDefined();
    expect(f.registrations).toEqual([]);
    expect(f.launches).toEqual([]);
  });

  test('refuses a pane runner and an unavailable ACP port', async () => {
    const f = fixture();
    await expect(f.subject.start(spec, { ...f.runner, key: 'tmux' }, env)).rejects.toBeDefined();
    const absent = fixture({ acp: () => undefined });
    await expect(absent.subject.start(spec, absent.runner, env)).rejects.toBeDefined();
    expect(await absent.subject.inject?.(spec.ferret, 'hello')).toBe('unavailable');
    expect(await absent.subject.replyDraft?.(spec.ferret, new AbortController().signal)).toBeUndefined();
  });

  test('keeps a runner refusal and omits an unproved conversation', async () => {
    const f = fixture();
    expect(await f.subject.start(spec, { ...f.runner, start: async () => err('failed') }, env)).toEqual(err('failed'));
    const noSession = fixture({
      acp: () => ({ trustEnvironment() {}, session: async () => undefined }) as unknown as AcpApi,
    });
    expect(await noSession.subject.start(spec, noSession.runner, env)).toEqual(ok({ running }));
  });

  test('installed quirk code supplies its narrow overrides; a missing quirk refuses at construction', async () => {
    const prepared: string[] = [];
    const quirk: AcpHarnessQuirk = {
      prepareHome: async value => {
        prepared.push(value.ferret);
        return { files: [], args: [] };
      },
      config: () => ({ thought_level: 'high' }),
      discover: async () => ({ found: false, reason: 'Sign in first' }),
    };
    const input = { ...entry, quirk: 'special-agent', resume: 'session/load' as const };
    expect(() => fixture({}, input)).toThrow('quirk plugin');
    const f = fixture({ quirks: new Map([['special-agent', quirk]]) }, input);
    expect(await f.subject.discover()).toEqual({ found: false, reason: 'Sign in first' });
    await f.subject.start(spec, f.runner, env);
    expect(prepared).toEqual([spec.ferret]);
    expect(f.prepared).toEqual([]);
    expect(f.launches[0]?.acp).toMatchObject({
      config: { thought_level: 'high' },
      resume: 'session/load',
    });
    const noConfig = fixture({ quirks: new Map([['special-agent', { config: () => undefined }]]) }, input);
    await noConfig.subject.start(spec, noConfig.runner, env);
    expect(noConfig.launches[0]?.acp).not.toHaveProperty('config');
  });

  test('a sign-in quirk must own its file preparation and can use its own MCP setup', async () => {
    const input = { ...entry, quirk: 'signed-agent' };
    expect(() => fixture({ quirks: new Map([['signed-agent', { fileCredentials: true }]]) }, input)).toThrow('prepare');
    const prepared: LaunchSpec[] = [];
    const f = fixture(
      {
        quirks: new Map([
          [
            'signed-agent',
            {
              fileCredentials: true,
              accepts: ['openai'],
              mcp: () => [],
              prepareHome: async spec => {
                prepared.push(spec);
                return { files: [], args: [] };
              },
            },
          ],
        ]),
      },
      input,
    );
    const signed = { ...spec, credential: {} } as LaunchSpec;
    expect((await f.subject.start(signed, f.runner, env)).ok).toBe(true);
    expect(prepared).toEqual([signed]);
    expect(f.subject.accepts).toEqual(['openai']);
  });
});

describe('registry ACP MCP launch parts', () => {
  const malformed: JsonValue[] = [
    null,
    [],
    'text',
    { command: 7 },
    { url: 'https://example.invalid', headers: { Bad: 1 } },
  ];
  test('normalizes stdio and HTTP defaults, preserving explicit values and names', () => {
    expect(
      registryAcpMcp({
        ...spec,
        parts: [
          { kind: 'instruction', id: 'i', text: 'hello' },
          { kind: 'mcp', name: 'stdio', config: { command: '/opt/mcp' } },
          {
            kind: 'mcp',
            name: 'explicit',
            config: { command: '/opt/mcp', args: ['--stdio'], env: { MODE: 'test' } },
          },
          { kind: 'mcp', name: 'web', config: { url: 'https://example.invalid/mcp' } },
          {
            kind: 'mcp',
            name: 'sse',
            config: {
              url: 'https://example.invalid/events',
              type: 'sse',
              headers: { Accept: 'text/event-stream' },
            },
          },
        ],
      }),
    ).toEqual([
      { name: 'stdio', command: '/opt/mcp', args: [], env: {} },
      { name: 'explicit', command: '/opt/mcp', args: ['--stdio'], env: { MODE: 'test' } },
      { name: 'web', url: 'https://example.invalid/mcp', type: 'http', headers: {} },
      {
        name: 'sse',
        url: 'https://example.invalid/events',
        type: 'sse',
        headers: { Accept: 'text/event-stream' },
      },
    ]);
  });
  test.each(
    malformed.map(config => ({
      config,
    })),
  )('refuses malformed MCP %j', ({ config }) => {
    expect(() => registryAcpMcp({ ...spec, parts: [{ kind: 'mcp', name: 'bad', config }] })).toThrow('invalid MCP');
  });
});
