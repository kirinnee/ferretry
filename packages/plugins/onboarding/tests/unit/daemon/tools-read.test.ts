import { describe, expect, test } from 'bun:test';
import type { TunnelProgramView } from '@ferretry/plugin-connections/contract';
import {
  byHandAll,
  type HostPlatform,
  type NixLook,
  type ToolState,
  ToolsViewSchema,
} from '../../../contract/index.ts';
import type { HostProbe } from '../../../daemon/lib/host-tools.ts';
import { lookAtNix } from '../../../daemon/lib/nix-look.ts';
import { NIX_INSTALLERS } from '../../../daemon/lib/nix-pin.ts';
import { NIX_SEARCH_PATH } from '../../../daemon/lib/nix-recipes.ts';
import { type Privilege, readTools } from '../../../daemon/lib/tools-read.ts';

interface Machine {
  readonly platform: HostPlatform;
  readonly commands?: Readonly<Record<string, string>>;
  readonly privilege?: Privilege;
  readonly fonts?: ToolState;
  readonly nix?: NixLook;
  readonly tunnel?: TunnelProgramView;
}

const LOOK = { ours: false, fits: true, prelude: [], end: [], install: { version: '2.36.1', sizeMb: 400 } };
const THERE: NixLook = { ...LOOK, there: true, way: 'nix' };
const FRESH: NixLook = { ...LOOK, there: false, way: 'nix' };

const probeOf = (machine: Machine): HostProbe => ({
  platform: machine.platform,
  which: async name => machine.commands?.[name],
  cloudflared: async () =>
    machine.commands?.cloudflared === undefined ? 'absent' : { path: machine.commands.cloudflared },
  isDirectory: async () => false,
  home: () => '/home/sam',
  commandLineTools: async () => 'installed',
});

const read = async (machine: Machine) => {
  const asked: string[] = [];
  const view = await readTools({
    probe: probeOf(machine),
    privilege: async () => {
      asked.push('sudo');
      return machine.privilege ?? 'asks';
    },
    fonts: async () => {
      if (machine.platform !== 'linux') asked.push('fonts');
      return machine.fonts ?? 'missing';
    },
    ...(machine.tunnel === undefined ? {} : { tunnel: async () => machine.tunnel }),
    ...(machine.nix === undefined
      ? {}
      : {
          nix: async () => ({
            look: machine.nix as NixLook,
            download: {
              path: '/home/sam/.ferretry/nix/download/nix-installer-x86_64-linux',
              installer: NIX_INSTALLERS['linux-x64'],
            },
          }),
        }),
  });
  return { view, asked };
};

const row = (view: Awaited<ReturnType<typeof read>>['view'], id: string) => view.tools.find(entry => entry.id === id);

describe('readTools: the password field', () => {
  test('where sudo asks, the tools get their command AND the view names the field; where it asks nothing there is no field at all', async () => {
    const asks = await read({ platform: 'linux', commands: { 'apt-get': '/usr/bin/apt-get' }, privilege: 'asks' });
    const got = row(asks.view, 'tmux')?.get;
    expect(got !== undefined && 'command' in got ? got.command : '').toContain('tmux');
    expect(asks.view.password).toEqual({ computer: 'this computer' });
    expect(ToolsViewSchema.safeParse(asks.view).success).toBe(true);
    for (const privilege of ['free', 'root', 'unknown'] as const) {
      const other = await read({ platform: 'linux', commands: { 'apt-get': '/usr/bin/apt-get' }, privilege });
      expect(other.view.password).toBeUndefined();
    }
  });

  test('Nix there before us: the view carries no root text and no Nix is installed; hand is the Nix line, never apt', async () => {
    const nix = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'asks', nix: THERE });
    const tmux = row(nix.view, 'tmux');
    expect(nix.view.nix).toMatchObject({ there: true, way: 'nix', prelude: [], end: [] });
    expect(tmux?.nixGet).toMatchObject({ root: false });
    // the group's one maker of the line (point a): every SHOWN Nix line quotes its word
    expect(tmux?.hand).toBe('nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#tmux"');
    expect(row(nix.view, 'chrome')?.offered).toBe(true);
    expect(ToolsViewSchema.safeParse(nix.view).success).toBe(true);
  });

  test('Nix to be installed: its tools say root, and the root text of the way nix is in the view', async () => {
    const got = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'asks', nix: FRESH });
    expect(row(got.view, 'tmux')?.nixGet).toMatchObject({ root: true });
    expect(got.view.nix?.prelude.join('\n')).toContain('flock -n 9');
    expect(got.view.nix?.prelude.join('\n')).toContain('install linux --no-confirm');
    expect(row(got.view, 'chrome')?.offered).toBeUndefined();
    expect(ToolsViewSchema.safeParse(got.view).success).toBe(true);
  });
});

describe('readTools', () => {
  test('a Linux box with apt and nothing else: the view is a valid wire shape and every tool is missing, tmux first', async () => {
    const { view } = await read({ platform: 'linux', commands: { 'apt-get': '/usr/bin/apt-get' }, privilege: 'free' });
    expect(ToolsViewSchema.safeParse(view).success).toBe(true);
    expect(view.manager).toBe('apt');
    expect(view.tools.map(entry => entry.id)).toEqual(['tmux', 'git', 'chrome', 'x11', 'fonts', 'jq']);
    expect(view.tools.map(entry => entry.need)).toEqual([
      'required',
      'recommended',
      'recommended',
      'recommended',
      'recommended',
      'extra',
      'extra',
    ]);
    expect(view.tools.every(entry => entry.state === 'missing')).toBe(true);
  });

  test('where sudo needs no password a missing tool carries the command Ferretry runs and where it comes from', async () => {
    const { view } = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'free' });
    const chrome = row(view, 'chrome')?.get;
    expect(chrome !== undefined && 'command' in chrome ? chrome.from.join(' ') : '').toContain('dl.google.com');
    const tmux = row(view, 'tmux')?.get;
    expect(tmux !== undefined && 'command' in tmux ? tmux.command : '').toBe('one tmux $apt install -y tmux');
  });

  test('where sudo cannot be asked (unknown) the row gets the line for the own terminal, nothing Ferretry runs', async () => {
    const { view } = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'unknown' });
    expect(row(view, 'tmux')?.get).toEqual({ byHand: 'sudo apt-get install -y tmux' });
    expect(view.tools.every(entry => entry.get !== undefined && 'byHand' in entry.get)).toBe(true);
  });

  test('Nix is a way, not a manager: the manager is the system one, nothing is asked of sudo for a computer that is complete', async () => {
    const { view } = await read({
      platform: 'linux',
      commands: { 'apt-get': '/usr/bin/apt-get', nix: '/nix/var/nix/profiles/default/bin/nix' },
      privilege: 'free',
    });
    expect(view.manager).toBe('apt');
  });

  test('a Nix that is on the computer but not on the daemon’s own path is found by the Nix folders (point b); a /nix with no answer is half, never run over', () => {
    const base = {
      platform: 'linux',
      arch: 'x86_64',
      systemd: true,
      nixos: false,
      nixDir: true,
      note: undefined,
      freeBytes: 50e9,
      chromeMissing: true,
      chosen: undefined,
    };
    const found = lookAtNix({ ...base, nixAnswers: '2.36.1' });
    expect(found).toMatchObject({ there: true, way: 'nix', prelude: [], end: [] });
    expect(NIX_SEARCH_PATH).toContain('/nix/var/nix/profiles/default/bin');
    const half = lookAtNix({ ...base, nixAnswers: undefined });
    expect(half).toMatchObject({ there: false, half: { began: false }, way: 'system' });
  });

  test('the Nix computer of the group: with Nix on it, tmux and git are named by their Nix line, never an apt line', async () => {
    const nix = await read({
      platform: 'linux',
      commands: { 'apt-get': '/usr/bin/apt-get' },
      privilege: 'free',
      nix: THERE,
    });
    for (const id of ['tmux', 'git']) {
      const hand = row(nix.view, id)?.hand ?? '';
      expect(hand).toContain('profile install "nixpkgs#');
      expect(hand).not.toContain('apt');
    }
  });

  test('every missing tool carries its one hand line, and apt carries the update line to run first', async () => {
    const { view } = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'asks' });
    expect(view.handFirst).toBe('sudo apt-get update');
    expect(view.tools.find(entry => entry.id === 'git')?.hand).toBe('sudo apt-get install -y git');
    expect(byHandAll(view, ['tmux', 'git'])).toBe(
      'sudo apt-get update ; sudo apt-get install -y tmux ; sudo apt-get install -y git',
    );
    const dnf = await read({ platform: 'linux', commands: { dnf: '/x' }, privilege: 'asks' });
    expect(dnf.view.handFirst).toBeUndefined();
  });

  test('already root: no password, so the command stands', async () => {
    const { view } = await read({ platform: 'linux', commands: { dnf: '/x' }, privilege: 'root' });
    expect(view.manager).toBe('dnf');
    expect(row(view, 'git')?.get).toHaveProperty('command');
  });

  test('fonts: missing is a recommended row with a command, present says nothing, a look that failed is "unknown"', async () => {
    const box = { platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'free' } as const;
    expect(row((await read(box)).view, 'fonts')).toMatchObject({
      label: 'Fonts',
      need: 'recommended',
      state: 'missing',
      hand: 'sudo apt-get install -y fonts-liberation',
      get: { command: 'one fonts $apt install -y fonts-liberation' },
    });
    const there = row((await read({ ...box, fonts: 'present' })).view, 'fonts');
    expect([there?.state, there?.get]).toEqual(['present', undefined]);
    const failed = await readTools({
      probe: probeOf(box),
      privilege: async () => 'free',
      fonts: async () => await Promise.reject(new Error('no shell')),
    });
    expect(row(failed, 'fonts')?.state).toBe('unknown');
  });

  test('sudo is asked about only when something is missing and the manager needs root', async () => {
    const complete = await read({
      platform: 'linux',
      commands: {
        'apt-get': '/x',
        tmux: '/x',
        git: '/x',
        chromium: '/x',
        Xvfb: '/x',
        x11vnc: '/x',
        gh: '/x',
        jq: '/x',
        cloudflared: '/x',
      },
      fonts: 'present',
    });
    expect(complete.asked).toEqual([]);
    expect(complete.view.tools.every(entry => entry.state === 'present' && entry.get === undefined)).toBe(true);
    const brew = await read({ platform: 'darwin', commands: { brew: '/x' } });
    expect(brew.asked).toEqual([]);
    expect(brew.view.manager).toBe('brew');
    expect(row(brew.view, 'tmux')?.get).toHaveProperty('command');
  });

  test('the view carries the fixed lines around the tools, so "What runs" shows the whole script', async () => {
    const { view } = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'free' });
    expect(view.prelude[0]).toBe('exec </dev/null');
    expect(view.end).toEqual(["echo '@@end'"]);
    const nix = await read({ platform: 'linux', commands: { nix: '/x' } });
    expect([nix.view.prelude, nix.view.end]).toEqual([[], []]);
  });

  test('a Mac has no Xvfb row; Nix gets a line and no command; no manager is said so', async () => {
    const mac = await read({ platform: 'darwin' });
    expect(mac.view.tools.some(entry => entry.id === 'x11' || entry.id === 'fonts')).toBe(false);
    expect(mac.asked).toEqual([]);
    const bare = await read({ platform: 'linux' });
    const line = row(bare.view, 'tmux')?.get;
    expect(line !== undefined && 'byHand' in line ? line.byHand : '').toContain('package manager');
    // words, not a command: nothing for the page to join with " ; " or to offer a copy button for
    expect(row(bare.view, 'tmux')?.hand).toBeUndefined();
    expect(bare.view.handFirst).toBeUndefined();
    expect(byHandAll(bare.view, ['tmux', 'git'])).toBe('');
  });

  test('a program the probe cannot look up is "unknown", never a guess, and the view is still a valid shape', async () => {
    const probe = { ...probeOf({ platform: 'linux', commands: { 'apt-get': '/usr/bin/apt-get' } }) };
    const failing = {
      ...probe,
      which: async (name: string) => (name === 'jq' ? Promise.reject(new Error('no')) : probe.which(name)),
    };
    const view = await readTools({ probe: failing, privilege: async () => 'free', fonts: async () => 'missing' });
    expect(row(view, 'jq')?.state).toBe('unknown');
    expect(ToolsViewSchema.safeParse(view).success).toBe(true);
  });

  test('jq is looked up by name; gh has no row, whether the computer has one or not (Ferretry brings its own)', async () => {
    const { view } = await read({
      platform: 'linux',
      commands: { 'apt-get': '/x', gh: '/usr/bin/gh' },
      privilege: 'free',
    });
    expect(row(view, 'jq')?.state).toBe('missing');
    expect(row(view, 'gh')).toBeUndefined();
    const without = await read({ platform: 'linux', commands: { 'apt-get': '/x' }, privilege: 'free' });
    expect(row(without.view, 'gh')).toBeUndefined();
  });
});

describe('readTools: the tunnel program', () => {
  const release = { version: '9.9.9', url: 'https://github.com/x', sizeMb: 40 };
  const missing: TunnelProgramView = { state: 'missing', waiting: false, release };
  const FULL = { tmux: '/x', git: '/x', 'google-chrome': '/x', Xvfb: '/x', x11vnc: '/x', gh: '/x', jq: '/x' };

  test('Connections off: no row on Linux, Homebrew’s row on a Mac', async () => {
    expect(row((await read({ platform: 'linux' })).view, 'cloudflared')).toBeUndefined();
    expect(row((await read({ platform: 'darwin', commands: { brew: '/x' } })).view, 'cloudflared')?.get).toHaveProperty(
      'command',
    );
  });

  test('Linux: an extra with the release Ferretry would load, no command, no line for a terminal; alone it asks sudo nothing', async () => {
    const got = await read({
      platform: 'linux',
      commands: { 'apt-get': '/x', ...FULL },
      fonts: 'present',
      tunnel: missing,
      nix: FRESH,
    });
    expect(row(got.view, 'cloudflared')).toEqual({
      id: 'cloudflared',
      label: 'Cloudflare tunnel',
      use: 'reach this computer from outside',
      need: 'extra',
      state: 'missing',
      from: { system: 'cloudflare' },
      load: release,
      sizeMb: { system: 40 },
    });
    expect(got.asked).toEqual([]);
    expect(got.view.password).toBeUndefined();
    expect(got.view.handFirst).toBeUndefined();
    expect(ToolsViewSchema.safeParse(got.view).success).toBe(true);
  });

  test('a Mac with Homebrew stays with Homebrew; a Mac without it gets the release', async () => {
    const brew = row(
      (await read({ platform: 'darwin', commands: { brew: '/x' }, tunnel: missing })).view,
      'cloudflared',
    );
    expect(brew?.get).toHaveProperty('command');
    expect(brew?.load).toBeUndefined();
    expect(row((await read({ platform: 'darwin', tunnel: missing })).view, 'cloudflared')?.load).toEqual(release);
  });

  test('here: no press, unless Ferretry’s own copy has a newer release; a waiting tunnel is said', async () => {
    const own: TunnelProgramView = { state: 'here', waiting: true, path: '/usr/bin/cloudflared', source: 'own' };
    const got = row((await read({ platform: 'linux', tunnel: own })).view, 'cloudflared');
    expect(got?.state).toBe('present');
    expect(got?.load).toBeUndefined();
    expect(got?.note).toBe('The tunnel is switched on and starts at the next try or restart.');
    const old: TunnelProgramView = { ...own, waiting: false, source: 'ferretry', version: '1', update: release };
    expect(row((await read({ platform: 'linux', tunnel: old })).view, 'cloudflared')?.load).toEqual(release);
  });

  test('no release for this computer, a changed copy and a FY_CLOUDFLARED that cannot run are each one sentence', async () => {
    const note = async (tunnel: TunnelProgramView) =>
      row((await read({ platform: 'linux', tunnel })).view, 'cloudflared')?.note;
    expect(await note({ state: 'missing', waiting: false })).toContain('has no cloudflared for this computer');
    expect(await note({ ...missing, changed: 'it was changed' })).toBe('It was changed. Install it again.');
    expect(await note({ state: 'unusable', waiting: true, path: '/nope' })).toContain('/nope');
  });
});

describe('readTools: the real folders of Nix', () => {
  const asNix = async (home: string | undefined, elsewhere = false) =>
    (
      await readTools({
        probe: probeOf({ platform: 'linux' }),
        privilege: async () => 'asks',
        fonts: async () => 'missing',
        nix: async () => ({
          look: FRESH,
          home,
          ...(elsewhere ? { elsewhere: true } : {}),
          download: { path: '/home/sam/.ferretry/nix/download/x', installer: NIX_INSTALLERS['linux-x64'] },
        }),
      })
    ).nix;
  test('/nix for the whole computer and the programs folder under Ferretry’s own home, with the real pin', async () => {
    const nix = await asNix('/home/sam/.local/share/ferretry');
    expect(nix?.folder?.nix).toBe('/nix');
    expect(nix?.folder?.programs).toMatch(/^\/home\/sam\/\.local\/share\/ferretry\/nix\/[0-9a-f]{12}\/profile$/u);
  });
  test('a home that cannot hold them names /nix alone, never a guess for the programs', async () => {
    expect((await asNix(undefined))?.folder).toEqual({ nix: '/nix' });
    expect((await asNix('/home/sam/.local/share/ferretry', true))?.folder).toEqual({ nix: '/nix' });
  });
});
