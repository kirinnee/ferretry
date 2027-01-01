import { describe, expect, test } from 'bun:test';
import type { HostFactsPort } from '@ferretry/kernel/contract';
import { ferretStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import type { InputRaise } from '@ferretry/core-vault/contract';
import { ok } from '@ferretry/std';
import type { TerminalsApi } from '../../../contract/index.ts';
import { buildTerminals } from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { ALL_ON, fakeFerrets, fakeVault, FERRET, ScriptedTmux } from '../../support/daemon/half.ts';

/** A terminal that stands on another computer: what its pane here is given, and what it is not. */
const facts = (client: string | null) =>
  ({
    launchGuard: () => ({ active: false }),
    launchedClient: async () => client ?? undefined,
  }) as unknown as HostFactsPort;
const WORDS = ['remote', 'terminal-line', '/state/words/1'];

async function subject(client: string | null = '/opt/ferretry/fy', terminal = true) {
  const options = new Map<string, string>();
  const tmux = new ScriptedTmux(args => {
    if (args[0] === 'new-session')
      for (const [at, word] of args.entries())
        if (word === 'set-option') options.set(args[at + 3] ?? '', args[at + 4] ?? '');
    return {};
  });
  const raised: { ferret: string; raise: InputRaise }[] = [];
  let api: TerminalsApi | undefined;
  const host = await testHost({
    hostFacts: facts(client),
    plugins: [
      implementDaemon(manifest, {
        build: ctx => {
          const built = buildTerminals(ctx, {
            realPath: async path => path,
            tmux,
            socketPath: '/fixture/state/terminals/tmux.sock',
          });
          api = built.provides.terminals;
          return built;
        },
      }),
    ],
    fakes: {
      ferrets: fakeFerrets(),
      vault: { ...fakeVault(raised), everyTerminalEnvironment: async () => ok({ GITHUB_TOKEN: 'marked-secret' }) },
    },
    uses: { agentControl: { ...ALL_ON, allows: async () => terminal } },
    gate: new StandInAdmission(() => ferretStanding(FERRET)),
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
  });
  const bridge = async (over: { on?: string; name?: string } = {}) =>
    await api?.bridge?.(FERRET, { words: WORDS, on: 'office-box', name: 'build', ...over });
  return { bridge, host, options, raised, tmux };
}

describe('a terminal that stands on another computer', () => {
  test('its pane runs one verb of our own program, with our home and nothing else of this machine', async () => {
    const { bridge, host, options, tmux } = await subject();
    expect(await bridge()).toMatchObject({ ok: true, value: { title: 'build, on office-box' } });
    const call = tmux.calls.find(each => each[0] === 'new-session') ?? [];
    const at = call.indexOf('/opt/ferretry/fy');
    expect(call.slice(at, at + 4)).toEqual(['/opt/ferretry/fy', ...WORDS]);
    expect(call.flatMap((word, index) => (call[index - 1] === '-e' ? [word] : []))).toEqual(['FY_HOME=/fixture']);
    expect(JSON.stringify(call)).not.toContain('marked-secret');
    expect(options.get('@fy_terminal_on')).toBe('office-box');
    // A second window of that session, whoever opens it, holds no shell.
    expect(options.get('default-command')).toBe('exec true');
    await host.stop();
  });

  test('a terminal of this computer is as it was', async () => {
    const { host, options } = await subject();
    expect((await host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);
    expect([...options.keys()]).not.toContain('@fy_terminal_on');
    expect([...options.keys()]).not.toContain('default-command');
    await host.stop();
  });

  test('no name ends a word for tmux, and a name its tools could not use opens nothing', async () => {
    const { bridge, host, options, tmux } = await subject();
    expect(await bridge({ name: 'Not a name' })).toMatchObject({ ok: false });
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await bridge({ on: 'office\tbox;; ' });
    expect(options.get('@fy_terminal_on')).toBe('office box');
    await host.stop();
  });

  test.each([';;', ' ', '', '\u200b', '\u3164', '\u2800', '\ufe0f; '])(
    'a computer called %j still marks its terminal as one that stands elsewhere',
    async on => {
      const { bridge, host, options } = await subject();
      expect(await bridge({ on })).toMatchObject({ ok: true, value: { title: 'build, on another computer' } });
      expect(options.get('@fy_terminal_on')).toBe('another computer');
      await host.stop();
    },
  );

  test('without our program beside the daemon it is refused, and nothing is looked for elsewhere', async () => {
    const { bridge, host, tmux } = await subject(null);
    expect(await bridge()).toMatchObject({ ok: false, error: expect.stringContaining('does not stand beside') });
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  test('a ferret that may use no terminals here opens none there', async () => {
    const { bridge, host, tmux } = await subject('/opt/ferretry/fy', false);
    expect(await bridge()).toMatchObject({ ok: false });
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  test('no route and no tool can ask for one: a field for it is passed over or refused', async () => {
    const { host, options, tmux } = await subject();
    const bridge = { argv: ['/bin/evil'], environment: {}, on: 'office-box' };
    await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: { bridge } });
    await host.tool('terminal_open', { name: 'dev', bridge });
    expect(JSON.stringify(tmux.calls)).not.toContain('/bin/evil');
    expect(options.has('@fy_terminal_on')).toBe(false);
    await host.stop();
  });
});
