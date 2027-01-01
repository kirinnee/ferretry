/**
 * The machine proxy reaches what a ferret OPENS, not only the ferret itself: a terminal or a job an AGENT opens is started
 * by the daemon's tmux server (not as the ferret's child), so Terminals asks Proxies' port for the same environment.
 * Owner-opened terminals stay outside (the switch's scope is `ferrets`); the switch off adds nothing.
 */
import { describe, expect, it } from 'bun:test';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { fakeProxies } from '@ferretry/plugin-proxies/contract/testing';
import { TmuxJobRuntime } from '../../../daemon/adapters/jobs/tmux-job-runtime.ts';
import { TmuxTerminalRuntime } from '../../../daemon/adapters/terminal/tmux-terminal-runtime.ts';
import { buildTerminals } from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { ALL_ON, fakeFerrets, fakeVault, FERRET, ScriptedTmux } from '../../support/daemon/half.ts';
import { unarmedHostFacts } from '../../support/daemon/host-facts.ts';

const PROXY_ENV = { HTTPS_PROXY: 'http://fy:tok@127.0.0.1:4242', NO_PROXY: '127.0.0.1,localhost' };
/** What a launch puts in the surroundings, without the name every terminal gets (`terminal-environment.test.ts`). */
const entries = (argv: readonly string[]): string[] =>
  argv.flatMap((word, at) => (argv[at - 1] === '-e' && !word.startsWith('FY_TERMINAL=') ? [word] : []));
const lastOpen = (tmux: ScriptedTmux): string[] =>
  entries(tmux.calls.findLast(call => call[0] === 'new-session') ?? []);
const shell = { shell: async () => '/bin/sh' };
const downForwarder = () => ({
  ...fakeProxies([], { via: 'us1' }),
  ferretEnvironment: async () => Promise.reject(new Error('listen EADDRINUSE')),
});
const REASON = 'The machine proxy is on but its forwarder is not running';

describe('the machine proxy environment: the runtimes', () => {
  const create = {
    ownerId: 'session-a',
    id: '0123456789ab',
    title: 'Terminal 1',
    cwd: '/tmp/w',
    size: { cols: 100, rows: 30 },
  };
  const terminal = (tmux: ScriptedTmux, agent: () => Promise<Record<string, string>>) =>
    new TmuxTerminalRuntime(
      tmux,
      () => 1_000,
      shell,
      undefined,
      () => ({ OWNER: '1' }),
      agent,
    );

  it('gives an agent-opened terminal the proxy environment over the owner environment, and an owner terminal none', async () => {
    const tmux = new ScriptedTmux();
    const runtime = terminal(tmux, async () => PROXY_ENV);

    await runtime.create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } });
    expect(lastOpen(tmux)).toEqual([
      'OWNER=1',
      'HTTPS_PROXY=http://fy:tok@127.0.0.1:4242',
      'NO_PROXY=127.0.0.1,localhost',
    ]);

    await runtime.create({ ...create, openedBy: { by: 'local' } });
    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
    await runtime.create({ ...create });
    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
  });

  it('asks at every agent open (a switch turned off is honoured at the next one)', async () => {
    const tmux = new ScriptedTmux();
    let now: Record<string, string> = PROXY_ENV;
    const runtime = terminal(tmux, async () => now);
    const agent = { ...create, openedBy: { by: 'agent', sessionId: 'session-a' } } as const;

    await runtime.create(agent);
    now = {};
    await runtime.create(agent);

    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
  });

  it('refuses to open an agent terminal when the proxy environment cannot be had: nothing is started around the proxy', async () => {
    const tmux = new ScriptedTmux();
    const runtime = terminal(tmux, async () => Promise.reject(new Error('the forwarder cannot start')));

    await expect(runtime.create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } })).rejects.toThrow(
      'the forwarder cannot start',
    );
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
  });

  it('gives a job an agent started the proxy environment, and a job a person started none', async () => {
    const tmux = new ScriptedTmux();
    const runtime = new TmuxJobRuntime(
      tmux,
      shell,
      undefined,
      () => ({ OWNER: '1' }),
      undefined,
      async () => PROXY_ENV,
    );
    const job = { owner: 'f1', id: 'abcdef012345', dir: '/state/j', cwd: '/work', command: 'curl x' };

    await runtime.start({ ...job, limited: true });
    expect(lastOpen(tmux)).toEqual([
      'OWNER=1',
      'HTTPS_PROXY=http://fy:tok@127.0.0.1:4242',
      'NO_PROXY=127.0.0.1,localhost',
    ]);
    await runtime.start({ ...job, limited: false });
    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
  });

  it('refuses to start an agent job when the proxy environment cannot be had', async () => {
    const tmux = new ScriptedTmux();
    const runtime = new TmuxJobRuntime(tmux, shell, undefined, undefined, undefined, async () =>
      Promise.reject(new Error('the forwarder cannot start')),
    );

    await expect(
      runtime.start({ owner: 'f1', id: 'abcdef012345', dir: '/d', cwd: '/w', command: 'x', limited: true }),
    ).rejects.toThrow('the forwarder cannot start');
    expect(tmux.calls).toEqual([]);
  });
});

describe("the machine proxy environment: the daemon asks Proxies' port", () => {
  async function subject(environment: Record<string, string>, forwarderDown = false) {
    const tmux = new ScriptedTmux();
    let caller: 'ferret' | 'owner' = 'owner';
    const plugin = implementDaemon(manifest, {
      build: ctx =>
        buildTerminals(ctx, {
          realPath: async path => path,
          tmux,
          socketPath: '/fixture/state/terminals/tmux.sock',
        }),
    });
    const host = await testHost({
      hostFacts: unarmedHostFacts,
      plugins: [plugin],
      fakes: { ferrets: fakeFerrets(), vault: fakeVault([]) },
      uses: {
        agentControl: ALL_ON,
        proxies: forwarderDown ? downForwarder() : fakeProxies([], { via: 'us1' }, environment),
      },
      gate: new StandInAdmission(() => (caller === 'ferret' ? ferretStanding(FERRET) : ownerStanding())),
      spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
    });
    return { host, tmux, as: (who: 'ferret' | 'owner') => (caller = who) };
  }

  it("switch on: a terminal an agent opens carries the proxy environment; the owner's own terminal does not", async () => {
    const { host, tmux, as } = await subject(PROXY_ENV);

    as('ferret');
    expect((await host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);
    expect(lastOpen(tmux)).toEqual(['HTTPS_PROXY=http://fy:tok@127.0.0.1:4242', 'NO_PROXY=127.0.0.1,localhost']);

    as('owner');
    expect((await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} })).status).toBe(201);
    expect(lastOpen(tmux)).toEqual([]);
    await host.stop();
  });

  it('a job an agent starts through the daemon route carries it too', async () => {
    const { host, tmux, as } = await subject(PROXY_ENV);

    as('ferret');
    // The scripted tmux lists no session, so the route's read-back says "no job"; what is proved is what tmux was told.
    await host.request('POST', `/v1/ferrets/${FERRET}/jobs`, { body: { command: 'curl x', cwd: '/' } });
    expect(lastOpen(tmux)).toEqual(['HTTPS_PROXY=http://fy:tok@127.0.0.1:4242', 'NO_PROXY=127.0.0.1,localhost']);
    await host.stop();
  });

  it('forwarder down: the agent is told why its terminal was not opened, and nothing is opened', async () => {
    const { host, tmux, as } = await subject(PROXY_ENV, true);

    as('ferret');
    const refused = await host.tool('terminal_open', { name: 'dev' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(REASON);
    expect(refused.text).toContain('listen EADDRINUSE');
    expect(refused.text).toContain('this terminal was not opened');
    expect(refused.text).toContain('Settings › Proxies');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  it('forwarder down: the job route answers the same sentence, not a bare failure', async () => {
    const { host, tmux, as } = await subject(PROXY_ENV, true);

    as('ferret');
    const refused = await host.request('POST', `/v1/ferrets/${FERRET}/jobs`, { body: { command: 'curl x', cwd: '/' } });
    expect(refused.status).toBe(502);
    expect(JSON.stringify(refused.body)).toContain(REASON);
    expect(JSON.stringify(refused.body)).toContain('this job was not opened');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  it('switch off: an agent-opened terminal carries nothing', async () => {
    const { host, tmux, as } = await subject({});

    as('ferret');
    expect((await host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);
    expect(lastOpen(tmux)).toEqual([]);
    await host.stop();
  });
});
