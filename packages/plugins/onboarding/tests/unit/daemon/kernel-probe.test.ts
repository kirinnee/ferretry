import { describe, expect, test } from 'bun:test';
import type { PathsPort, SpawnPort } from '@ferretry/kernel/contract';
import type { TunnelProgramView } from '@ferretry/plugin-connections/contract';
import { kernelProbe, platformOf } from '../../../daemon/adapters/kernel-probe.ts';

type Deps = Parameters<typeof kernelProbe>[0];

const make = (over: {
  readonly exit?: number;
  readonly throws?: boolean;
  readonly located?: Awaited<ReturnType<PathsPort['locate']>>;
  readonly platform?: string;
  readonly tunnel?: TunnelProgramView;
  /** The folder a `gh` stands in. */
  readonly gh?: string;
}) => {
  const ran: string[] = [];
  const deps: Deps = {
    paths: {
      which: async (name: string) =>
        name === 'tmux' ? '/usr/bin/tmux' : name === 'gh' && over.gh !== undefined ? `${over.gh}/gh` : undefined,
      stateHomeHolding: async (path: string) => (path === '/Users/sam/.ferretry' ? path : undefined),
      locate: async () => over.located ?? { kind: 'absent' },
      checkDirectory: async (path: string) =>
        path === '/Applications/Google Chrome.app'
          ? { ok: true, value: { realPath: path } }
          : { ok: false, error: { reason: 'not_a_directory', sentence: 'no' } },
      home: () => '/Users/sam',
    } as unknown as Deps['paths'],
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        ran.push(`${program} ${args.join(' ')}`);
        if (over.throws === true) throw new Error('not found');
        return { exitCode: over.exit ?? 0, stdout: '', stderr: '' };
      },
    } as unknown as Pick<SpawnPort, 'run'>,
    counters: { platform: over.platform ?? 'darwin' },
    ...(over.tunnel === undefined ? {} : { tunnel: async () => over.tunnel }),
  };
  return { probe: kernelProbe(deps), ran };
};

describe('kernelProbe', () => {
  test('the platform name is one of the three the card writes for', () => {
    expect(platformOf('linux')).toBe('linux');
    expect(platformOf('darwin')).toBe('darwin');
    expect(platformOf('win32')).toBe('other');
  });

  test('a command is looked up by name; an app folder is a directory check', async () => {
    const { probe, ran } = make({});
    expect(await probe.which('tmux')).toBe('/usr/bin/tmux');
    expect(await probe.which('git')).toBeUndefined();
    expect(await probe.isDirectory('/Applications/Google Chrome.app')).toBe(true);
    expect(await probe.isDirectory('/Applications/Chromium.app')).toBe(false);
    expect(probe.home()).toBe('/Users/sam');
    expect(ran).toEqual([]);
  });

  test('gh counts only where Ferretry’s own gh takes one from: one in ~/.local/bin is still to install', async () => {
    const own = '/Users/sam/.local/share/ferretry/nix/now/bin';
    expect(await make({ gh: own }).probe.which('gh')).toBe(`${own}/gh`);
    expect(await make({ gh: '/usr/bin' }).probe.which('gh')).toBe('/usr/bin/gh');
    expect(await make({ gh: '/Users/sam/.local/bin' }).probe.which('gh')).toBeUndefined();
    expect(await make({}).probe.which('gh')).toBeUndefined();
  });

  test('`xcode-select -p`: exit 0 is installed, any other exit is absent, a spawn that cannot run is unknown', async () => {
    const installed = make({ exit: 0 });
    expect(await installed.probe.commandLineTools()).toBe('installed');
    expect(installed.ran).toEqual(['xcode-select -p']);
    expect(await make({ exit: 2 }).probe.commandLineTools()).toBe('absent');
    expect(await make({ throws: true }).probe.commandLineTools()).toBe('unknown');
  });

  test('cloudflared is the tunnel’s own answer: found, absent, or an override that cannot run', async () => {
    expect(await make({ located: { kind: 'found', path: '/opt/cf', via: 'override' } }).probe.cloudflared()).toEqual({
      path: '/opt/cf',
    });
    expect(await make({}).probe.cloudflared()).toBe('absent');
    expect(
      await make({
        located: { kind: 'override_unusable', variable: 'FY_CLOUDFLARED', path: '/nope' },
      }).probe.cloudflared(),
    ).toBe('unusable');
  });

  test('with Connections on, its own answer counts and the search path is not asked', async () => {
    const said = async (view: TunnelProgramView) =>
      await make({ tunnel: view, located: { kind: 'found', path: '/other', via: 'path' } }).probe.cloudflared();
    expect(await said({ state: 'here', waiting: false, path: '/own/cf', source: 'ferretry' })).toEqual({
      path: '/own/cf',
    });
    expect(await said({ state: 'missing', waiting: false })).toBe('absent');
    expect(await said({ state: 'unusable', waiting: false, path: '/nope' })).toBe('unusable');
  });
});
