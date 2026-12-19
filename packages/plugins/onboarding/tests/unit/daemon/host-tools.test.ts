import { describe, expect, test } from 'bun:test';
import { HostToolsViewSchema, type HostPlatform } from '../../../contract/index.ts';
import { findingOf, HOST_DOCTOR_IDS, hostDoctor } from '../../../daemon/lib/host-doctor.ts';
import { type CommandLineTools, type HostProbe, readHostTools } from '../../../daemon/lib/host-tools.ts';

interface Machine {
  readonly platform: HostPlatform;
  /** command name -> where it is */
  readonly commands?: Readonly<Record<string, string>>;
  readonly folders?: readonly string[];
  readonly cloudflared?: { readonly path: string } | 'absent' | 'unusable';
  readonly tools?: CommandLineTools;
  readonly throws?: readonly string[];
}

/** A machine written longhand: what is on its search path, which app folders exist, and what `xcode-select -p` says. */
function probeOf(machine: Machine): HostProbe & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    platform: machine.platform,
    which: async name => {
      asked.push(name);
      if (machine.throws?.includes(name) === true) throw new Error('the kernel refused');
      return machine.commands?.[name];
    },
    cloudflared: async () => machine.cloudflared ?? 'absent',
    isDirectory: async path => machine.folders?.includes(path) === true,
    home: () => '/Users/sam',
    commandLineTools: async () => machine.tools ?? 'installed',
  };
}

const rowOf = async (machine: Machine, id: string) => {
  const view = await readHostTools(probeOf(machine));
  return view.tools.find(row => row.id === id);
};

describe('readHostTools', () => {
  test('a fully equipped Linux box has every row present, in the card order, and the view is a valid wire shape', async () => {
    const view = await readHostTools(
      probeOf({
        platform: 'linux',
        commands: {
          tmux: '/usr/bin/tmux',
          git: '/usr/bin/git',
          chromium: '/usr/bin/chromium',
          Xvfb: '/usr/bin/Xvfb',
          x11vnc: '/usr/bin/x11vnc',
        },
        cloudflared: { path: '/usr/bin/cloudflared' },
      }),
    );
    expect(HostToolsViewSchema.safeParse(view).success).toBe(true);
    expect(view.tools.map(row => `${row.id}:${row.state}`)).toEqual([
      'tmux:present',
      'git:present',
      'chrome:present',
      'x11:present',
      'cloudflared:present',
    ]);
    expect(view.tools.every(row => row.fix === undefined)).toBe(true);
  });

  test('a bare Linux box says what each missing tool breaks and the apt line that gets it', async () => {
    const view = await readHostTools(probeOf({ platform: 'linux' }));
    const by = Object.fromEntries(view.tools.map(row => [row.id, row]));
    expect(by.tmux).toMatchObject({ state: 'missing', needed: 'required' });
    expect(by.tmux?.line).toBe('Claude Code and Codex ferrets need tmux, and it is not on this machine.');
    expect(by.tmux?.fix).toContain('sudo apt install tmux');
    expect(by.git?.fix).toContain('sudo apt install git');
    expect(by.chrome?.line).toBe('Browser pages need Chrome or Chromium on this machine.');
    expect(by.x11?.line).toContain('Signing in to a site in a real window needs Xvfb and x11vnc');
    expect(by.x11?.fix).toContain('sudo apt install xvfb x11vnc');
    expect(by.cloudflared?.line).toContain('Relay works without it');
    expect(by.cloudflared?.needed).toBe('optional');
  });

  test('x11 names only the half that is missing', async () => {
    const row = await rowOf({ platform: 'linux', commands: { Xvfb: '/usr/bin/Xvfb' } }, 'x11');
    expect(row?.state).toBe('missing');
    expect(row?.line).toContain('x11vnc is not on this machine');
  });

  test('a Mac has no Xvfb row, installs tmux with brew and finds Chrome as an app folder (also under ~/Applications)', async () => {
    const view = await readHostTools(
      probeOf({ platform: 'darwin', folders: ['/Users/sam/Applications/Chromium.app'] }),
    );
    expect(view.tools.map(row => row.id)).toEqual(['tmux', 'git', 'chrome', 'cloudflared']);
    expect(view.tools.find(row => row.id === 'tmux')?.fix).toBe('Install it with `brew install tmux`.');
    expect(view.tools.find(row => row.id === 'chrome')).toMatchObject({
      state: 'present',
      found: '/Users/sam/Applications/Chromium.app',
    });
  });

  test('Chrome missing on a Mac says where to get it and the FY_CHROME_BIN way out', async () => {
    const row = await rowOf({ platform: 'darwin' }, 'chrome');
    expect(row?.fix).toContain('brew install --cask google-chrome');
    expect(row?.fix).toContain('FY_CHROME_BIN');
  });

  test('on a Mac the /usr/bin/git stub is not git: without the Command Line Tools the row says `xcode-select --install`', async () => {
    const row = await rowOf({ platform: 'darwin', commands: { git: '/usr/bin/git' }, tools: 'absent' }, 'git');
    expect(row).toMatchObject({
      state: 'missing',
      needed: 'required',
      fix: 'Run `xcode-select --install`, then check again.',
    });
    expect(row?.line).toContain('stub');
  });

  test('on a Mac with the Command Line Tools, git is there; a Homebrew git needs no tools at all', async () => {
    expect(
      (await rowOf({ platform: 'darwin', commands: { git: '/usr/bin/git' }, tools: 'installed' }, 'git'))?.state,
    ).toBe('present');
    const brew = probeOf({ platform: 'darwin', commands: { git: '/opt/homebrew/bin/git' }, tools: 'absent' });
    expect((await readHostTools(brew)).tools.find(row => row.id === 'git')).toMatchObject({
      state: 'present',
      found: '/opt/homebrew/bin/git',
    });
  });

  test('a check that cannot say is `unknown`, never `missing`', async () => {
    const row = await rowOf({ platform: 'darwin', tools: 'unknown' }, 'git');
    expect(row?.state).toBe('unknown');
    expect(row?.fix).toBeUndefined();
  });

  test('a lookup the kernel refuses makes that one row unknown and leaves the others read', async () => {
    const view = await readHostTools(
      probeOf({ platform: 'linux', throws: ['tmux'], commands: { git: '/usr/bin/git' } }),
    );
    expect(view.tools.find(row => row.id === 'tmux')?.state).toBe('unknown');
    expect(view.tools.find(row => row.id === 'git')?.state).toBe('present');
  });

  test('FY_CLOUDFLARED naming a program that cannot run says so and does not fall back', async () => {
    const row = await rowOf({ platform: 'linux', cloudflared: 'unusable' }, 'cloudflared');
    expect(row?.state).toBe('missing');
    expect(row?.line).toContain('FY_CLOUDFLARED');
  });

  test('another system gets the sentences and no command to run', async () => {
    const row = await rowOf({ platform: 'other' }, 'tmux');
    expect(row?.fix).toBe('Install tmux with your system’s package manager.');
  });

  test('no command is run to look: git, tmux and Chrome are only looked up by name', async () => {
    const probe = probeOf({ platform: 'linux' });
    await readHostTools(probe);
    expect(probe.asked).toEqual(expect.arrayContaining(['tmux', 'git', 'google-chrome', 'chromium', 'Xvfb', 'x11vnc']));
  });
});

describe('the doctor rows', () => {
  test('tmux is Terminals’ row, so this plugin declares the rest', () => {
    expect([...HOST_DOCTOR_IDS]).toEqual(['git', 'chrome', 'x11', 'cloudflared']);
  });

  test('a missing required tool is a failure; a missing optional one is a warning that names what is lost', async () => {
    const probe = probeOf({ platform: 'darwin', commands: { git: '/usr/bin/git' }, tools: 'absent' });
    expect(await hostDoctor(probe, 'git')()).toMatchObject({ state: 'fail', requirement: 'required', name: 'git' });
    expect(await hostDoctor(probe, 'chrome')()).toMatchObject({ state: 'warn', requirement: 'optional' });
  });

  test('a present tool is ok and reports where it is', async () => {
    const probe = probeOf({ platform: 'linux', commands: { git: '/usr/bin/git' } });
    expect(await hostDoctor(probe, 'git')()).toMatchObject({ state: 'ok', detail: '/usr/bin/git' });
  });

  test('Xvfb on a Mac is the `n/a` row, never a warning', async () => {
    expect(await hostDoctor(probeOf({ platform: 'darwin' }), 'x11')()).toMatchObject({
      state: 'ok',
      notApplicable: true,
    });
  });

  test('an unknown row is a warning, not a failure', () => {
    expect(
      findingOf({ id: 'git', label: 'git', state: 'unknown', needed: 'required', line: 'Could not tell.' }),
    ).toMatchObject({ state: 'warn' });
  });
});
