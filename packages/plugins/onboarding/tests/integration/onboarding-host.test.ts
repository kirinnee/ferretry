import { describe, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { TunnelProgramPort, type TunnelProgramView } from '@ferretry/plugin-connections/contract';
import {
  ONBOARDING_CODES,
  ONBOARDING_PROGRESS,
  OnboardingChanged,
  OnboardingPort,
  HostToolsViewSchema,
  InstallJobSchema,
  ToolsViewSchema,
  OnboardingViewSchema,
  StepViewSchema,
} from '../../contract/index.ts';
import { onboardingConformance } from '../../contract/testing/index.ts';
import onboarding from '../../daemon/index.ts';

/** A data-only plugin that declares first-run steps the way the owning plugins' manifests do. */
function stepper(id: string, steps: readonly { id: string; title: string; order: number }[]) {
  return implementDaemon(
    definePlugin({ id, title: id, version: '5.0.0', api: 5, core: false, kinds: ['command'], onboarding: steps }),
    { build: () => ({}) },
  );
}

const harnesses = stepper('claude-code', [{ id: 'harness', title: 'Claude Code', order: 20 }]);
const logins = stepper('logins', [{ id: 'login', title: 'Sign in', order: 30 }]);
const shells = stepper('shells', [{ id: 'nix', title: 'Shells', order: 80 }]);

const boot = () =>
  testHost({ plugins: [shells, logins, harnesses, onboarding], clock: fixedClock('2026-11-06T09:00:00.000Z') });

/*
 * GAP(kernel-testing): the in-memory test store (`packages/core/kernel/testing/state.ts` parseDocument) strips `format`
 * and validates the bare document only, while the real store (`host/state/format.ts` shapeOf) also tries a schema that
 * names `format` (as `ProgressSchema` does, frozen contract). So a SECOND read or write of `progress.json` is judged
 * damaged here. Cases that need one are `test.todo` below and are covered against a faithful store in
 * tests/unit/daemon/service.test.ts.
 */
describe('onboarding daemon half', () => {
  test('GET /v1/onboarding lists the snapshot steps in order, all pending, not complete', async () => {
    const host = await boot();
    const response = await host.request('GET', '/v1/onboarding');
    expect(response.status).toBe(200);
    const view = OnboardingViewSchema.parse(response.json());
    expect(view.steps.map(step => `${step.plugin}:${step.id}`)).toEqual([
      'onboarding:appearance',
      'onboarding:agents',
      'onboarding:host-tools',
      'onboarding:sign-in',
      'onboarding:name',
      'onboarding:permissions',
      'claude-code:harness',
      'logins:login',
      'onboarding:mcp',
      'shells:nix',
    ]);
    expect(view.steps.every(step => step.state === 'pending')).toBe(true);
    expect(view.complete).toBe(false);
  });

  test('GET /v1/onboarding/host-tools answers every tool that applies, in the card order, in the wire shape', async () => {
    const host = await boot();
    const response = await host.request('GET', '/v1/onboarding/host-tools');
    expect(response.status).toBe(200);
    const view = HostToolsViewSchema.parse(response.json());
    expect(view.tools.slice(0, 3).map(row => row.id)).toEqual(['tmux', 'git', 'chrome']);
    expect(view.tools.at(-1)?.id).toBe('cloudflared');
  });

  test('n2 the composed daemon answers setUp true when Runtimes lists a runtime, false when it lists none', async () => {
    const withRuntimes = async (listed: readonly unknown[]) =>
      (
        await testHost({
          plugins: [shells, logins, harnesses, onboarding],
          clock: fixedClock('2026-11-06T09:00:00.000Z'),
          uses: { runtimes: { list: async () => listed } },
        })
      ).request('GET', '/v1/onboarding');
    expect(OnboardingViewSchema.parse((await withRuntimes([{ id: 'r1' }])).json()).setUp).toBe(true);
    expect(OnboardingViewSchema.parse((await withRuntimes([])).json()).setUp).toBe(false);
    expect(OnboardingViewSchema.parse((await (await boot()).request('GET', '/v1/onboarding')).json()).setUp).toBe(
      false,
    );
  });

  test('an answer is recorded with the clock time and announced', async () => {
    const host = await boot();
    const response = await host.request('POST', '/v1/onboarding/steps/logins/login', { body: { state: 'found' } });
    expect(response.status).toBe(200);
    expect(StepViewSchema.parse(response.json())).toMatchObject({
      plugin: 'logins',
      id: 'login',
      state: 'found',
      at: '2026-11-06T09:00:00.000Z',
    });
    expect(host.published).toContainEqual({
      event: OnboardingChanged.name,
      payload: { plugin: 'logins', step: 'login' },
    });
  });

  test('an answer for a step no plugin declared is 404 onboarding_unknown_step and writes nothing', async () => {
    const host = await boot();
    const response = await host.request('POST', '/v1/onboarding/steps/logins/nope', { body: { state: 'done' } });
    expect(response.status).toBe(404);
    expect(response.json<{ code: string }>().code).toBe(ONBOARDING_CODES.unknownStep);
    expect(host.state('onboarding').raw(ONBOARDING_PROGRESS)).toBeUndefined();
  });

  test('an answer other than found, done, later or skipped is refused as 400', async () => {
    const host = await boot();
    for (const body of [{ state: 'pending' }, { state: 'done', extra: 1 }, {}])
      expect((await host.request('POST', '/v1/onboarding/steps/logins/login', { body })).status).toBe(400);
  });

  describe('install facts on GET /v1/onboarding', () => {
    const NAMES: Record<string, string> = { 'claude-code': 'Claude Code', antigravity: 'Antigravity', codex: 'Codex' };
    /** A Ferrets whose install answers are scripted and synchronous, as the real port's are. */
    const ferretsWith = (install: (key: string) => unknown) => ({
      harnesses: () => Object.keys(NAMES),
      harnessFacts: (key: string) => ({ displayName: NAMES[key] }),
      harnessInstall: install,
    });
    const view = async (ferrets: unknown) => {
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        uses: { ferrets },
      });
      const started = performance.now();
      const response = await host.request('GET', '/v1/onboarding');
      return { view: OnboardingViewSchema.parse(response.json()), ms: performance.now() - started };
    };

    test('every harness carries install and accepts: installed with its version, not installed with its reason (Antigravity included), or still checking', async () => {
      const { view: answered } = await view(
        ferretsWith(key =>
          key === 'claude-code'
            ? { accepts: ['anthropic', 'api-key'], install: { found: true, version: '2.1.0' } }
            : key === 'antigravity'
              ? { accepts: [], install: { found: false, reason: 'Install the Antigravity CLI (agy) and sign in once' } }
              : { accepts: ['openai', 'api-key'] },
        ),
      );
      expect(answered.harnesses).toEqual([
        {
          key: 'claude-code',
          label: 'Claude Code',
          accepts: ['anthropic', 'api-key'],
          install: { found: true, version: '2.1.0' },
        },
        {
          key: 'antigravity',
          label: 'Antigravity',
          accepts: [],
          install: { found: false, reason: 'Install the Antigravity CLI (agy) and sign in once' },
        },
        { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'] },
      ]);
    });

    test('a reading that is still pending (a discover() that never answers) does not delay the answer', async () => {
      const pending = new Promise<never>(() => {});
      let asked = 0;
      const { view: answered, ms } = await view(
        ferretsWith(() => {
          asked += 1;
          void pending;
          return { accepts: [] };
        }),
      );
      expect(asked).toBe(3);
      expect(answered.harnesses?.every(harness => harness.install === undefined)).toBe(true);
      expect(ms).toBeLessThan(500);
    });

    test('a daemon whose Ferrets has no install facts answers the list exactly as before', async () => {
      const { view: answered } = await view({
        harnesses: () => ['codex'],
        harnessFacts: () => ({ displayName: 'Codex' }),
      });
      expect(answered.harnesses).toEqual([{ key: 'codex', label: 'Codex' }]);
    });
  });

  test('reset answers 204 with no body', async () => {
    const host = await boot();
    const response = await host.request('POST', '/v1/onboarding/reset');
    expect(response.status).toBe(204);
    expect(response.body).toBe('');
  });

  test('a damaged progress.json is answered 503 store_damaged, never as an empty run', async () => {
    const host = await boot();
    host.state('onboarding').plant(ONBOARDING_PROGRESS, '{ not json');
    const response = await host.request('GET', '/v1/onboarding');
    expect(response.status).toBe(503);
    expect(response.json<{ code: string }>().code).toBe('store_damaged');
  });

  test('the provided port passes the contract conformance suite', async () => {
    const host = await boot();
    expect((await onboardingConformance(() => host.provided(OnboardingPort))).ok).toBe(true);
  });

  describe('the host tools card over the kernel ports the daemon hands the plugin', () => {
    const rowsOf = async (options: {
      readonly platform?: string;
      readonly spawn?: Parameters<typeof testHost>[0]['spawn'];
      readonly operatorVariables?: Record<string, string>;
    }) => {
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: {
          platform: options.platform ?? 'darwin',
          io: async () => '',
          stat: async () => '',
        },
        ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
        ...(options.operatorVariables === undefined ? {} : { operatorVariables: options.operatorVariables }),
      });
      const view = HostToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/host-tools')).json());
      return new Map(view.tools.map(row => [row.id, row]));
    };

    test('a Mac asks `xcode-select -p` for git: exit 0 is present, another exit is missing, a spawn that cannot run is unknown', async () => {
      const ran: string[] = [];
      const answering = (exitCode: number) => async (program: string, args: readonly string[]) => {
        ran.push(`${program} ${args.join(' ')}`);
        return { exitCode, signal: null, stdout: '', stderr: '' };
      };
      const installed = await rowsOf({ spawn: answering(0) });
      const absent = await rowsOf({ spawn: answering(2) });
      const unrunnable = await rowsOf({
        spawn: async () => {
          throw new Error('xcode-select could not be started');
        },
      });
      expect([installed, absent, unrunnable].map(rows => rows.get('git')?.state)).toEqual([
        'present',
        'missing',
        'unknown',
      ]);
      expect(ran).toEqual(['xcode-select -p', 'xcode-select -p']);
    });

    test('cloudflared is the tunnel’s own answer: the operator’s FY_CLOUDFLARED path, or an override that cannot run', async () => {
      const unusable = await rowsOf({
        platform: 'linux',
        operatorVariables: { FY_CLOUDFLARED: '/nowhere/cloudflared' },
      });
      expect(unusable.get('cloudflared')?.state).toBe('missing');
      expect(unusable.get('cloudflared')?.fix).toBe('Point FY_CLOUDFLARED at the cloudflared program, or unset it.');
      expect(unusable.get('cloudflared')?.found).toBeUndefined();
    });
  });

  describe('the tools route and the one install job over the kernel ports', () => {
    /** A Linux machine with apt and nothing else; sudo asks for a password (`sudo -n -k true` exits 1) unless the test says it does not. */
    const aptBox = async (sudoExit: number) => {
      const ran: string[] = [];
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: { platform: 'linux', io: async () => '', stat: async () => '' },
        executables: ['/usr/bin/apt-get'],
        searchPath: '/usr/bin',
        spawn: async (program: string, args: readonly string[]) => {
          ran.push(`${program} ${args.join(' ')}`);
          return program === '/usr/bin/id'
            ? { exitCode: 0, signal: null, stdout: '1000\n', stderr: '' }
            : { exitCode: sudoExit, signal: null, stdout: '', stderr: '' };
        },
      });
      return { host, ran };
    };

    test('GET /v1/onboarding/tools answers the manager, every tool missing, the command that runs and ONE password field where sudo asks', async () => {
      const { host, ran } = await aptBox(1);
      const response = await host.request('GET', '/v1/onboarding/tools');
      expect(response.status).toBe(200);
      const view = ToolsViewSchema.parse(response.json());
      expect(view.manager).toBe('apt');
      expect(view.tools.map(row => row.id)).toEqual(['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq']);
      const tmuxGet = view.tools.find(row => row.id === 'tmux')?.get;
      expect(tmuxGet !== undefined && 'command' in tmuxGet ? tmuxGet.command : '').toContain('tmux');
      expect(view.password?.computer).toBeTruthy();
      expect(view.job).toBeUndefined();
      // nothing was installed and sudo was only asked, never given a password or a command
      expect(ran.filter(line => line.includes('sudo'))).toEqual(['/usr/bin/sudo -n -k true']);
    });

    test('with Connections on, "Cloudflare tunnel" is a row it answers for, and a press asks it alone: no child, no sudo', async () => {
      let asked = 0;
      let here = false;
      const connections = implementDaemon(
        definePlugin({
          id: 'connections',
          title: 'connections',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: ['command'],
          provides: { tunnelProgram: TunnelProgramPort },
        }),
        {
          build: () => ({
            provides: {
              tunnelProgram: {
                read: async (): Promise<TunnelProgramView> =>
                  here
                    ? { state: 'here', waiting: false, path: '/own/cloudflared', source: 'ferretry', version: '9.9.9' }
                    : {
                        state: 'missing',
                        waiting: false,
                        release: { version: '9.9.9', url: 'https://github.com/x', sizeMb: 40 },
                      },
                install: async () => {
                  asked += 1;
                  here = true;
                  return { installed: true as const };
                },
              },
            },
          }),
        },
      );
      const ran: string[] = [];
      const host = await testHost({
        plugins: [shells, logins, harnesses, connections, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: { platform: 'linux', io: async () => '', stat: async () => '' },
        executables: ['/usr/bin/apt-get'],
        searchPath: '/usr/bin',
        spawn: async (program: string) => {
          ran.push(program);
          return { exitCode: 1, signal: null, stdout: '', stderr: '' };
        },
      });
      const row = async () =>
        ToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/tools')).json()).tools.find(
          tool => tool.id === 'cloudflared',
        );
      expect(await row()).toMatchObject({ state: 'missing', need: 'extra', load: { version: '9.9.9' } });
      ran.length = 0;
      const pressed = await host.request('POST', '/v1/onboarding/tools/install', { body: { tools: ['cloudflared'] } });
      expect(pressed.status).toBeLessThan(300);
      for (let i = 0; i < 100 && (await row())?.state !== 'present'; i += 1) await Bun.sleep(5);
      expect(await row()).toMatchObject({ state: 'present' });
      expect(asked).toBe(1);
      expect(ran.filter(program => /sudo|\/sh$/u.test(program))).toEqual([]);
      const hostTools = HostToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/host-tools')).json());
      expect(hostTools.tools.find(tool => tool.id === 'cloudflared')?.found).toBe('/own/cloudflared');
    });

    test('where sudo needs no password the rows carry the command that runs and where it comes from, and there is no field', async () => {
      const { host } = await aptBox(0);
      const view = ToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/tools')).json());
      expect(view.password).toBeUndefined();
      const chrome = view.tools.find(row => row.id === 'chrome')?.get;
      expect(chrome !== undefined && 'command' in chrome ? chrome.from.join(' ') : '').toContain(
        'https://dl.google.com/linux/chrome/deb/',
      );
    });

    test('sudo that cannot even be asked: the tools show their line for a terminal (privilege unknown), nothing is started', async () => {
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: { platform: 'linux', io: async () => '', stat: async () => '' },
        executables: ['/usr/bin/apt-get'],
        searchPath: '/usr/bin',
        spawn: async () => {
          throw new Error('sudo is not there');
        },
      });
      const view = ToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/tools')).json());
      expect(view.tools.find(row => row.id === 'tmux')?.get).toEqual({ byHand: 'sudo apt-get install -y tmux' });
    });

    test('a press where sudo needs no password starts ONE sealed child with the fixed script, its stdin closed (the kernel start port)', async () => {
      const started: Array<{ program: string; args: readonly string[]; options: unknown }> = [];
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: { platform: 'linux', io: async () => '', stat: async () => '' },
        executables: ['/usr/bin/apt-get'],
        searchPath: '/usr/bin',
        spawn: async (program: string) =>
          program === '/usr/bin/id'
            ? { exitCode: 0, signal: null, stdout: '1000\n', stderr: '' }
            : { exitCode: 0, signal: null, stdout: '', stderr: '' },
        start: (program, args, options) => {
          started.push({ program, args, options });
          const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
          return {
            pid: 1,
            stdout: empty(),
            stderr: empty(),
            write: () => undefined,
            kill: () => undefined,
            exited: Promise.resolve(0),
            pipes: [],
            closePipes: () => undefined,
          };
        },
      });
      const response = await host.request('POST', '/v1/onboarding/tools/install', { body: { tools: ['tmux'] } });
      expect(response.status).toBe(200);
      expect(started).toHaveLength(1);
      expect(started[0]?.program).toBe('/usr/bin/sudo');
      expect(started[0]?.args.slice(0, 5)).toEqual(['-n', '-k', '--', '/bin/sh', '-c']);
      expect(started[0]?.options).toMatchObject({ sealed: true, stdin: '' });
    });

    test('a press with a password where sudo asks: ONE sudo -k -S -p child gets the password as its whole stdin, and the answer never holds it', async () => {
      const started: Array<{ program: string; args: readonly string[]; stdin: string | undefined }> = [];
      const host = await testHost({
        plugins: [shells, logins, harnesses, onboarding],
        clock: fixedClock('2026-11-06T09:00:00.000Z'),
        selfCounters: { platform: 'linux', io: async () => '', stat: async () => '' },
        executables: ['/usr/bin/apt-get'],
        searchPath: '/usr/bin',
        spawn: async (program: string) =>
          program === '/usr/bin/id'
            ? { exitCode: 0, signal: null, stdout: '1000\n', stderr: '' }
            : { exitCode: 1, signal: null, stdout: '', stderr: '' },
        start: (program, args, options) => {
          const stdin = options?.stdin;
          started.push({
            program,
            args,
            stdin:
              stdin === undefined ? undefined : typeof stdin === 'string' ? stdin : new TextDecoder().decode(stdin),
          });
          const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
          return {
            pid: 1,
            stdout: empty(),
            stderr: empty(),
            write: () => undefined,
            kill: () => undefined,
            exited: Promise.resolve(1),
            pipes: [],
            closePipes: () => undefined,
          };
        },
      });
      const response = await host.request('POST', '/v1/onboarding/tools/install', {
        body: { tools: ['tmux'], password: 'MARKER-pw' },
      });
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.json())).not.toContain('MARKER-pw');
      expect(started).toHaveLength(1);
      expect(started[0]?.program).toBe('/usr/bin/sudo');
      expect(started[0]?.args.slice(0, 5)).toEqual(['-k', '-S', '-p', '', '--']);
      expect(JSON.stringify(started[0]?.args)).not.toContain('MARKER-pw');
      expect(started[0]?.stdin).toBe('MARKER-pw\n');
    });

    test('POST /v1/onboarding/tools/install names ids only: an unknown id or extra field is refused as 400 and nothing runs', async () => {
      const { host, ran } = await aptBox(0);
      for (const body of [{ tools: ['rm -rf /'] }, { tools: [] }, { tools: ['tmux'], command: 'x' }, {}])
        expect((await host.request('POST', '/v1/onboarding/tools/install', { body })).status).toBe(400);
      // a password is ONE line: a line break would give sudo several guesses in one press; refused, nothing started, no value in the answer
      const twoLines = await host.request('POST', '/v1/onboarding/tools/install', {
        body: { tools: ['tmux'], password: 'MARKER-first\nMARKER-second' },
      });
      expect(twoLines.status).toBe(400);
      expect(JSON.stringify(twoLines.json())).not.toContain('MARKER');
      expect(ran.filter(line => line.includes('sudo'))).toEqual([]);
    });

    test('a press where sudo would ask for a password and none came starts nothing: the job is finished, each tool says why and gives its line', async () => {
      const { host, ran } = await aptBox(1);
      const response = await host.request('POST', '/v1/onboarding/tools/install', { body: { tools: ['git', 'tmux'] } });
      expect(response.status).toBe(200);
      const job = InstallJobSchema.parse(response.json());
      expect(job.state).toBe('finished');
      expect(job.tools.map(tool => [tool.id, tool.state, tool.byHand])).toEqual([
        ['tmux', 'failed', 'sudo apt-get install -y tmux'],
        ['git', 'failed', 'sudo apt-get install -y git'],
      ]);
      expect(ran.some(line => line.includes('install'))).toBe(false);
      const again = ToolsViewSchema.parse((await host.request('GET', '/v1/onboarding/tools')).json());
      expect(again.job?.id).toBe(job.id);
    });
  });

  test.todo('an answered step shows on the next read, and every step answered completes the run (kernel-testing GAP)');
  test.todo('reset forgets every answer and announces each step it cleared (kernel-testing GAP)');
  test.todo('progress survives a daemon restart (kernel-testing GAP)');
});
