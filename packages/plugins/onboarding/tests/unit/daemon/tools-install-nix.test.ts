import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { InstallJob, NixLook, ToolsView } from '../../../contract/index.ts';
import type { HostProbe } from '../../../daemon/lib/host-tools.ts';
import { NIX_INSTALLERS } from '../../../daemon/lib/nix-pin.ts';
import { type InstallChild, ToolsInstaller } from '../../../daemon/lib/tools-install.ts';
import { type Privilege, readTools } from '../../../daemon/lib/tools-read.ts';

const BY = { kind: 'host' } as const;
const ARM = NIX_INSTALLERS['linux-arm64'];
const INTEL = NIX_INSTALLERS['linux-x64'];

const stream = (lines: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.map(line => `${line}\n`).join('')));
      controller.close();
    },
  });

const LOOK = { ours: false, fits: true, prelude: [], end: [], install: { version: '2.36.1', sizeMb: 400 } };

interface World {
  readonly there?: boolean;
  readonly installer?: typeof ARM;
  readonly home?: string;
  readonly privilege?: Privilege;
  /** What the root text prints (marker lines); the programs it "installs" appear in `programs`. */
  readonly root?: (programs: Set<string>) => string[];
  readonly person?: (programs: Set<string>) => string[];
  readonly downloads?: boolean;
  readonly folderOk?: boolean;
  /** What sudo says on its error stream. */
  readonly said?: string[];
  /** Once a program has been started the machine can no longer be read. */
  readonly readFailsOnceStarted?: boolean;
  /** The data folder is asked about this many times without trouble, then the next question throws. */
  readonly homeAnswers?: number;
  /** The download step breaks before it can even answer (it throws instead of saying no). */
  readonly downloadBreaks?: boolean;
  /** Where the downloaded installer is said to be. */
  readonly downloadPath?: string;
  /** Nix is there from the moment the root run has been run (a first press installed it). */
  readonly thereAfterRoot?: boolean;
}

const tmuxThen = (programs: Set<string>, lines: string[]): string[] => {
  programs.add('tmux');
  return lines;
};

function world(options: World) {
  const programs = new Set<string>(['apt-get']);
  const linked = { now: false };
  const runs: Array<{ program: string; text: string }> = [];
  const calls: string[] = [];
  const unreadable = { now: false };
  const asked = { home: 0 };
  const probe: HostProbe = {
    platform: 'linux',
    which: async name => (programs.has(name) ? `/x/${name}` : undefined),
    cloudflared: async () => 'absent',
    isDirectory: async () => false,
    home: () => '/home/sam',
    commandLineTools: async () => 'installed',
  };
  const installer = options.installer ?? INTEL;
  const lookNow = (): NixLook => ({
    ...LOOK,
    there:
      options.there === true || (options.thereAfterRoot === true && runs.some(run => run.text.includes('flock -n 9'))),
    way: 'nix',
  });
  const installerAsked = { privilege: 0 };
  const read = async (): Promise<ToolsView> => {
    if (unreadable.now) throw new Error('the machine does not answer');
    return await readTools({
      probe,
      privilege: async () => options.privilege ?? 'free',
      fonts: async () => 'present',
      nix: async () => ({ look: lookNow(), download: { path: '/home/sam/.ferretry/nix/download/x', installer } }),
    });
  };
  const job = new ToolsInstaller({
    now: () => instantFromEpochMs(1_800_000_000_000),
    start: (program, args): InstallChild => {
      const text = args.at(-1) ?? '';
      runs.push({ program, text });
      if (options.readFailsOnceStarted === true) unreadable.now = true;
      const isRoot = text.includes('flock -n 9');
      const lines = (isRoot ? options.root?.(programs) : options.person?.(programs)) ?? ["echo '@@end'"];
      return { stdout: stream(lines), stderr: stream(options.said ?? []), exited: Promise.resolve(0) };
    },
    read,
    privilege: async () => {
      installerAsked.privilege += 1;
      return options.privilege ?? 'free';
    },
    audit: async () => {},
    nix: {
      download: async () => {
        if (options.downloadBreaks === true) throw new Error('the download step broke');
        calls.push('download');
        return options.downloads === false
          ? undefined
          : { path: options.downloadPath ?? '/home/sam/.ferretry/nix/download/x', installer };
      },
      cleanup: async () => {
        calls.push('cleanup');
      },
      switchLink: async () => {
        calls.push('switch');
        linked.now = true;
        for (const name of ['tmux', 'git']) programs.add(name);
        return 'moved' as const;
      },
      fontsLink: async () => {
        calls.push('fonts');
      },
      note: async state => {
        calls.push(`note:${state}`);
      },
      folderOk: async () => options.folderOk !== false,
      choose: async way => {
        calls.push(`choose:${way}`);
      },
      dataHome: async () => {
        asked.home += 1;
        if (options.homeAnswers !== undefined && asked.home > options.homeAnswers)
          throw new Error('the kernel does not answer');
        return options.home ?? '/home/sam/.ferretry';
      },
    },
  });
  return { job, runs, calls, programs, linked, installerAsked };
}

const finished = async (installer: ToolsInstaller, first: InstallJob): Promise<InstallJob> => {
  for (let i = 0; i < 300 && installer.current()?.state !== 'finished'; i += 1)
    await new Promise(r => setTimeout(r, 5));
  return installer.current() ?? first;
};

const goodRoot = (programs: Set<string>): string[] => {
  programs.add('google-chrome');
  return ['@@begin', '@@nix ready', '@@start chrome', '@@ok chrome', '@@end'];
};
const goodPerson = (): string[] => [
  '@@begin',
  '@@start tmux',
  '@@ok tmux',
  '@@start git',
  '@@ok git',
  '@@answers tmux',
  '@@answers git',
  '@@built',
  '@@end',
];

describe('the press by way of Nix', () => {
  test('ON ARM the text that runs holds the ARM installer, never the Intel one', async () => {
    const w = world({ installer: ARM, root: goodRoot, person: goodPerson });
    await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, undefined, 'nix'));
    const root = w.runs.find(run => run.text.includes('flock -n 9'))?.text ?? '';
    expect(root).toContain(ARM.sha256);
    expect(root).toContain(`-eq ${ARM.bytes}`);
    expect(root).not.toContain(INTEL.sha256);
    expect(root).not.toContain(`-eq ${INTEL.bytes}`);
  });

  test('green: root once (Nix + Chrome), then the person part, the link is switched, cleanup runs, tools are here', async () => {
    const w = world({ root: goodRoot, person: goodPerson });
    const job = await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, undefined, 'nix'));
    expect(w.runs.map(run => run.program)).toEqual(['/usr/bin/sudo', '/bin/sh']);
    expect(w.runs[0]?.text).toContain('flock -n 9');
    expect(w.runs[1]?.text).toContain('profile install');
    expect(w.calls).toEqual(['choose:nix', 'download', 'note:began', 'note:done', 'cleanup', 'switch']);
    expect(job.nix).toEqual({ state: 'ready' });
    expect(job.tools.map(tool => [tool.id, tool.state])).toEqual([
      ['tmux', 'here'],
      ['git', 'here'],
      ['chrome', 'here'],
    ]);
  });

  test('Nix there before us: no root run at all, no Nix part in the job, no download', async () => {
    const w = world({ there: true, person: goodPerson });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]?.text).not.toContain('flock');
    expect(job.nix).toBeUndefined();
    expect(w.calls).toEqual(['choose:nix', 'switch']);
    expect(job.tools.every(tool => tool.state === 'here')).toBe(true);
  });

  test('tmux answers, git does not: the link IS switched (no ferret starts without tmux) and only git is named as failed', async () => {
    const w = world({
      there: true,
      person: () => [
        '@@begin',
        '@@start tmux',
        '@@ok tmux',
        '@@start git',
        '@@failed git',
        '@@answers tmux',
        '@@built',
        '@@end',
      ],
    });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(w.calls).toContain('switch');
    expect(job.tools.map(tool => [tool.id, tool.state])).toEqual([
      ['tmux', 'here'],
      ['git', 'failed'],
    ]);
  });

  test('tmux does not answer: the link is NOT switched and nothing is "here"', async () => {
    const w = world({
      there: true,
      person: () => [
        '@@begin',
        '@@start tmux',
        '@@ok tmux',
        '@@start git',
        '@@ok git',
        '@@answers git',
        '@@built',
        '@@end',
      ],
    });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(w.calls).not.toContain('switch');
    expect(job.tools.every(tool => tool.state === 'failed')).toBe(true);
  });

  test('Nix left out by root (the file was not the one): ONE fixed sentence, the same run got the tools by the system manager', async () => {
    const w = world({
      root: programs => {
        programs.add('tmux');
        programs.add('git');
        return ['@@begin', '@@nix left-out sha', '@@start tmux', '@@ok tmux', '@@start git', '@@ok git', '@@end'];
      },
    });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(job.nix).toEqual({
      state: 'left-out',
      why: 'The Nix download was not the file we expect, so it was not run.',
    });
    expect(w.runs).toHaveLength(1);
    expect(w.calls).not.toContain('switch');
    expect(job.tools.every(tool => tool.state === 'here')).toBe(true);
  });

  test('a word root prints that we do not know is not shown: the fixed sentence of the installer stands', async () => {
    const w = world({ root: () => ['@@begin', '@@nix left-out rm -rf /home/sam', '@@end'] });
    const job = await finished(w.job, await w.job.start(['tmux'], BY, undefined, 'nix'));
    expect(job.nix?.why).toBe('The Nix installer stopped, so the system’s own packages are used.');
  });

  test('releases.nixos.org not reached: said, and the system manager runs by itself', async () => {
    const w = world({
      downloads: false,
      root: programs => tmuxThen(programs, ['@@begin', '@@start tmux', '@@ok tmux', '@@end']),
    });
    const job = await finished(w.job, await w.job.start(['tmux'], BY, undefined, 'nix'));
    expect(job.nix).toEqual({ state: 'left-out', why: 'This computer could not reach releases.nixos.org.' });
    expect(w.runs[0]?.text).not.toContain('nixgo');
  });

  test('a computer that is busy (another root run): nothing changed, said so, no person part', async () => {
    const w = world({ root: () => ['@@begin', '@@busy', '@@end'], person: goodPerson });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(w.runs).toHaveLength(1);
    expect(job.tools.every(tool => tool.state === 'failed' && tool.why?.includes('Another install'))).toBe(true);
    expect(job.nix).toBeUndefined();
  });

  test('no way named: the system way, and the job says so (never root work the page did not name)', async () => {
    const w = world({ root: programs => tmuxThen(programs, ['@@begin', '@@start tmux', '@@ok tmux', '@@end']) });
    const job = await finished(w.job, await w.job.start(['tmux'], BY));
    expect(job.nix?.state).toBe('left-out');
    expect(w.runs[0]?.text).not.toContain('nixgo');
    expect(w.calls).not.toContain('download');
  });

  test('a home with a blank or an @ cannot stand in our text: the system way with a sentence, nothing is left "waiting"', async () => {
    const w = world({
      home: '/home/sam@work/.ferretry',
      root: programs => tmuxThen(programs, ['@@begin', '@@start tmux', '@@ok tmux', '@@end']),
    });
    const job = await finished(w.job, await w.job.start(['tmux'], BY, undefined, 'nix'));
    expect(job.nix?.state).toBe('left-out');
    expect(job.tools.some(tool => tool.state === 'waiting')).toBe(false);
    expect(w.calls).not.toContain('download');
  });
});

describe('a home whose name our text cannot hold', () => {
  const odd = '/home/sam@work/.ferretry';
  test('the read does not fail: Nix does not fit, one fixed sentence, the way is the system one', async () => {
    const probe: HostProbe = {
      platform: 'linux',
      which: async () => undefined,
      cloudflared: async () => 'absent',
      isDirectory: async () => false,
      home: () => '/home/sam',
      commandLineTools: async () => 'installed',
    };
    const view = await readTools({
      probe,
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({
        look: { ...LOOK, there: false, way: 'nix' },
        download: { path: `${odd}/nix/download/x`, installer: INTEL },
        home: odd,
      }),
    });
    expect(view.nix).toMatchObject({ fits: false, way: 'system', prelude: [], end: [] });
    expect(view.nix?.reason).toContain('has a name Nix cannot use');
    expect(view.tools.length).toBeGreaterThan(0);
  });
});

describe('our own folders cannot be made the safe way', () => {
  test('left-out with the folder sentence, nothing downloaded, nothing run as root for Nix; apt is the way', async () => {
    const w = world({
      folderOk: false,
      root: programs => tmuxThen(programs, ['@@begin', '@@start tmux', '@@ok tmux', '@@end']),
    });
    const job = await finished(w.job, await w.job.start(['tmux'], BY, undefined, 'nix'));
    expect(job.nix).toMatchObject({ state: 'left-out' });
    expect(job.nix?.why).toContain('could not make its own folder for Nix safely');
    expect(w.calls).not.toContain('download');
    expect(w.runs.every(run => !run.text.includes('nixgo'))).toBe(true);
  });
});

describe('the way the press carried is stored', () => {
  test('choose is called with the way', async () => {
    const w = world({ root: goodRoot, person: goodPerson });
    await finished(w.job, await w.job.start(['tmux'], BY, undefined, 'system'));
    expect(w.calls).toContain('choose:system');
  });
});

describe('a daemon whose home is not the default folder', () => {
  test('no Nix way: one fixed sentence, the system manager runs, no download, nothing is made in another home', async () => {
    const w = world({ root: programs => tmuxThen(programs, ['@@begin', '@@start tmux', '@@ok tmux', '@@end']) });
    // the same world, but the daemon cannot name its home as the default one
    const other = new ToolsInstaller({
      now: () => instantFromEpochMs(1_800_000_000_000),
      start: (program, args): InstallChild => {
        w.runs.push({ program, text: args.at(-1) ?? '' });
        return {
          stdout: stream(['@@begin', '@@start tmux', '@@ok tmux', '@@end']),
          stderr: stream([]),
          exited: Promise.resolve(0),
        };
      },
      read: async () =>
        await readTools({
          probe: {
            platform: 'linux',
            which: async name => (w.programs.has(name) ? `/x/${name}` : name === 'apt-get' ? '/x/apt-get' : undefined),
            cloudflared: async () => 'absent',
            isDirectory: async () => false,
            home: () => '/home/sam',
            commandLineTools: async () => 'installed',
          },
          privilege: async () => 'free',
          fonts: async () => 'present',
          nix: async () => ({ look: { ...LOOK, there: false, way: 'nix' }, elsewhere: true }),
        }),
      privilege: async () => 'free',
      audit: async () => {},
      nix: {
        download: async () => {
          w.calls.push('download');
          return undefined;
        },
        cleanup: async () => {},
        switchLink: async () => 'failed' as const,
        fontsLink: async () => {},
        note: async () => {},
        dataHome: async () => undefined,
      },
    });
    const job = await finished(other, await other.start(['tmux'], BY, undefined, 'nix'));
    expect(job.nix?.why).toContain('keeps its files in a folder of its own');
    expect(w.calls).not.toContain('download');
    expect(w.runs.every(run => !run.text.includes('nixgo') && !run.text.includes('profile install'))).toBe(true);
  });
});

describe('Nix is on the computer but this Ferretry has no usable home: never apt', () => {
  const probeOf = (programs: ReadonlySet<string>): HostProbe => ({
    platform: 'linux',
    which: async name => (programs.has(name) ? `/x/${name}` : name === 'apt-get' ? '/x/apt-get' : undefined),
    cloudflared: async () => 'absent',
    isDirectory: async () => false,
    home: () => '/home/sam',
    commandLineTools: async () => 'installed',
  });
  const readOf = (programs: Set<string>) => async () =>
    await readTools({
      probe: probeOf(programs),
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({ look: { ...LOOK, there: true, way: 'nix' }, elsewhere: true }),
    });

  test('the read: tmux and git get no press, only the Nix line by hand; the sentence does not say system packages are used', async () => {
    const view = await readOf(new Set())();
    const tmux = view.tools.find(tool => tool.id === 'tmux');
    expect(tmux?.get).toEqual({ byHand: expect.stringContaining('nixpkgs') });
    expect(tmux?.hand).toContain('nix');
    expect(JSON.stringify(tmux)).not.toContain('apt-get');
    expect(view.nix?.reason).toContain('Nix is already on this computer');
    expect(view.nix?.reason).not.toContain('system’s own packages');
  });

  test('the press: those tools fail with the Nix line by hand, root and apt never run', async () => {
    const w = world({ root: () => [] });
    const installer = new ToolsInstaller({
      now: () => instantFromEpochMs(1_800_000_000_000),
      start: (program, args): InstallChild => {
        w.runs.push({ program, text: args.at(-1) ?? '' });
        return { stdout: stream([]), stderr: stream([]), exited: Promise.resolve(0) };
      },
      read: readOf(new Set()),
      privilege: async () => 'free',
      audit: async () => {},
      nix: {
        download: async () => undefined,
        cleanup: async () => {},
        switchLink: async () => 'failed' as const,
        fontsLink: async () => {},
        note: async () => {},
        dataHome: async () => undefined,
      },
    });
    const job = await finished(installer, await installer.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(job.tools.map(tool => tool.state)).toEqual(['failed', 'failed']);
    expect(job.tools[0]?.byHand).toContain('nix');
    expect(w.runs).toEqual([]);
  });
});

describe('Nix is recommended: row.get stays the system text', () => {
  test('the way "system" draws apt, the Nix text is in nixGet only', async () => {
    const view = await readTools({
      probe: {
        platform: 'linux',
        which: async name => (name === 'apt-get' ? '/x/apt-get' : undefined),
        cloudflared: async () => 'absent',
        isDirectory: async () => false,
        home: () => '/home/sam',
        commandLineTools: async () => 'installed',
      },
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({
        look: { ...LOOK, there: false, way: 'nix' },
        download: { path: '/home/sam/.ferretry/nix/download/x', installer: INTEL },
        home: '/home/sam/.ferretry',
      }),
    });
    const tmux = view.tools.find(tool => tool.id === 'tmux');
    expect(JSON.stringify(tmux?.get)).toContain('$apt');
    expect(JSON.stringify(tmux?.get)).not.toContain('nix profile');
    expect(tmux?.nixGet?.command).toContain('nix');
  });
});

describe('a /nix that does not answer', () => {
  const halfLook = (began: boolean) => ({
    ...LOOK,
    there: false,
    fits: false,
    way: 'system' as const,
    reason: 'Nix is half installed on this computer.',
    half: { began },
  });
  const probe = (): HostProbe => ({
    platform: 'linux',
    which: async name => (name === 'apt-get' ? '/x/apt-get' : undefined),
    cloudflared: async () => 'absent',
    isDirectory: async () => false,
    home: () => '/home/sam',
    commandLineTools: async () => 'installed',
  });
  const readHalf = (began: boolean) => async () =>
    await readTools({
      probe: probe(),
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({ look: halfLook(began), home: '/home/sam/.ferretry' }),
    });

  test('not ours: no press for any tool (Chrome too), the system line by hand, one sentence', async () => {
    const view = await readHalf(false)();
    for (const tool of view.tools.filter(row => row.state === 'missing')) {
      expect(tool.get).toEqual({ byHand: expect.stringContaining('apt-get') });
      expect(tool.nixGet).toBeUndefined();
    }
    expect(view.nix?.reason).toContain('half installed on this computer, so nothing is installed for you');
  });

  test('not ours, the press (any way): nothing runs, every tool says the same words and has the system line', async () => {
    for (const way of ['nix', 'system'] as const) {
      const w = world({ root: () => [] });
      const installer = new ToolsInstaller({
        now: () => instantFromEpochMs(1_800_000_000_000),
        start: (program, args): InstallChild => {
          w.runs.push({ program, text: args.at(-1) ?? '' });
          return { stdout: stream([]), stderr: stream([]), exited: Promise.resolve(0) };
        },
        read: readHalf(false),
        privilege: async () => 'free',
        audit: async () => {},
        nix: {
          download: async () => undefined,
          cleanup: async () => {},
          switchLink: async () => 'failed' as const,
          fontsLink: async () => {},
          note: async () => {},
          dataHome: async () => '/home/sam/.ferretry',
        },
      });
      const job = await finished(installer, await installer.start(['tmux', 'chrome'], BY, undefined, way));
      expect(job.tools.every(tool => tool.state === 'failed' && tool.why?.includes('half installed'))).toBe(true);
      expect(job.tools.every(tool => tool.byHand?.includes('apt-get'))).toBe(true);
      expect(w.runs).toEqual([]);
    }
  });

  test('ours (our installer broke off): the system way keeps its press, as before', async () => {
    const view = await readHalf(true)();
    const tmux = view.tools.find(row => row.id === 'tmux');
    expect(tmux?.get).toMatchObject({ command: expect.stringContaining('$apt') });
  });
});

describe('Nix there, home cannot be used: the by-hand line is the pasted line and nothing runs, whatever the way', () => {
  const probe = (): HostProbe => ({
    platform: 'linux',
    which: async name => (name === 'apt-get' ? '/x/apt-get' : undefined),
    cloudflared: async () => 'absent',
    isDirectory: async () => false,
    home: () => '/home/sam',
    commandLineTools: async () => 'installed',
  });
  const readOdd = async () =>
    await readTools({
      probe: probe(),
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({ look: { ...LOOK, there: true, way: 'nix' }, home: '/home/sam@work/.ferretry' }),
    });

  test('get.byHand equals hand for every tool Nix carries (no inner twice/$P text)', async () => {
    const view = await readOdd();
    for (const id of ['tmux', 'git', 'gh', 'jq'] as const) {
      const row = view.tools.find(tool => tool.id === id);
      if (row === undefined || row.state !== 'missing') continue;
      expect(row.get).toEqual({ byHand: row.hand ?? '' });
      expect(row.hand).not.toContain('twice');
      expect(row.hand).not.toContain('$P');
    }
  });

  for (const way of ['nix', 'system'] as const) {
    test(`way ${way}: an odd home name runs nothing`, async () => {
      const w = world({ root: () => [] });
      const installer = new ToolsInstaller({
        now: () => instantFromEpochMs(1_800_000_000_000),
        start: (program, args): InstallChild => {
          w.runs.push({ program, text: args.at(-1) ?? '' });
          return { stdout: stream([]), stderr: stream([]), exited: Promise.resolve(0) };
        },
        read: readOdd,
        privilege: async () => 'free',
        audit: async () => {},
        nix: {
          download: async () => undefined,
          cleanup: async () => {},
          switchLink: async () => 'failed' as const,
          fontsLink: async () => {},
          note: async () => {},
          dataHome: async () => '/home/sam@work/.ferretry',
        },
      });
      const job = await finished(installer, await installer.start(['tmux', 'git'], BY, undefined, way));
      expect(job.tools.every(tool => tool.state === 'failed')).toBe(true);
      expect(w.runs).toEqual([]);
    });
  }
});

describe('handFirst (the system refresh line)', () => {
  const readWith = async (home: string, nixThere: boolean) =>
    await readTools({
      probe: {
        platform: 'linux',
        which: async name => (name === 'apt-get' ? '/x/apt-get' : undefined),
        cloudflared: async () => 'absent',
        isDirectory: async () => false,
        home: () => '/home/sam',
        commandLineTools: async () => 'installed',
      },
      privilege: async () => 'free',
      fonts: async () => 'present',
      nix: async () => ({ look: { ...LOOK, there: nixThere, way: 'nix' }, home }),
    });

  test('Nix there, home unusable: only Nix lines behind it, so no sudo apt-get update in front', async () => {
    const view = await readWith('/home/sam@work/.ferretry', true);
    expect(view.tools.filter(row => row.state === 'missing' && row.id !== 'chrome').length).toBeGreaterThan(0);
    const system = view.tools.some(
      row => row.state === 'missing' && row.hand !== undefined && !row.hand.includes('nix'),
    );
    expect(view.handFirst === undefined).toBe(!system);
  });

  test('no Nix there: the system lines are behind it, the refresh line stays', async () => {
    const view = await readWith('/home/sam/.ferretry', false);
    expect(view.handFirst).toBeDefined();
  });
});

describe('the person text says the folder is not safe', () => {
  test('every tool says the folder sentence, never "did not answer" and never a network fault', async () => {
    const w = world({ there: true, person: () => ['@@begin', '@@nix left-out folder', '@@end'] });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix'));
    expect(job.tools.every(tool => tool.state === 'failed')).toBe(true);
    for (const tool of job.tools) {
      expect(tool.why).toContain('could not make its own folder for Nix safely');
      expect(tool.why).not.toContain('did not answer');
      expect(tool.why).not.toContain('releases.nixos.org');
    }
  });
});

describe('what a person is told when the press could not be finished', () => {
  const tools = ['tmux', 'git'] as const;
  const wordsOf = (job: InstallJob) => job.tools.map(tool => [tool.id, tool.state, tool.why]);

  test('Nix has to be installed first and sudo asks for a password nobody gave: the Nix tools fail with "needs your password", nothing runs', async () => {
    const w = world({ privilege: 'asks' });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(w.runs).toEqual([]);
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'This one needs your computer’s password.'],
      ['git', 'failed', 'This one needs your computer’s password.'],
    ]);
    expect(job.nix).toEqual({ state: 'left-out', why: 'This one needs your computer’s password.' });
  });

  test('the press breaks in the middle (the data folder stops answering when the person part starts): nothing stays "waiting", every tool says it could not tell, the job is finished', async () => {
    const w = world({ there: true, person: goodPerson, homeAnswers: 3 });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(job.state).toBe('finished');
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'Ferretry could not tell whether it is here.'],
      ['git', 'failed', 'Ferretry could not tell whether it is here.'],
    ]);
  });

  test('the Nix download cannot be fetched: Nix is left out with the "could not reach releases.nixos.org" sentence and the system manager still puts the tools in', async () => {
    const w = world({
      downloadBreaks: true,
      root: programs => {
        programs.add('tmux');
        programs.add('git');
        return ['@@begin', '@@start tmux', '@@ok tmux', '@@start git', '@@ok git', '@@end'];
      },
    });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(job.nix).toEqual({ state: 'left-out', why: 'This computer could not reach releases.nixos.org.' });
    expect(wordsOf(job)).toEqual([
      ['tmux', 'here', undefined],
      ['git', 'here', undefined],
    ]);
  });

  test('the downloaded file has a path our text cannot hold: the press breaks, Nix is left out with the installer sentence, nothing stays "installing"', async () => {
    const w = world({ downloadPath: '/home/sam/my files/x', root: () => ["echo '@@end'"] });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(job.state).toBe('finished');
    expect(w.runs).toEqual([]);
    expect(job.nix).toEqual({
      state: 'left-out',
      why: 'The Nix installer stopped, so the system’s own packages are used.',
    });
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'Ferretry could not tell whether it is here.'],
      ['git', 'failed', 'Ferretry could not tell whether it is here.'],
    ]);
  });

  test('sudo said no and says nothing more: the tools say the system did not let the install start', async () => {
    const w = world({ root: () => ["echo '@@end'"] });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'The system did not let the install start. Nothing was changed.'],
      ['git', 'failed', 'The system did not let the install start. Nothing was changed.'],
    ]);
    expect(job.nix).toBeUndefined();
  });

  test('a wrong password: the tools say it was not accepted and nothing was changed', async () => {
    const w = world({ privilege: 'asks', root: () => ["echo '@@end'"], said: ['Sorry, try again.'] });
    const job = await finished(w.job, await w.job.start([...tools], BY, 'not it', 'nix'));
    expect(job.refused).toBe('wrong-password');
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'That password was not accepted. Nothing was changed.'],
      ['git', 'failed', 'That password was not accepted. Nothing was changed.'],
    ]);
  });

  test('the computer cannot be read after the run: the tools say Ferretry could not tell, never "here"', async () => {
    const w = world({ root: () => ["echo '@@end'"], readFailsOnceStarted: true });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    expect(wordsOf(job)).toEqual([
      ['tmux', 'failed', 'Ferretry could not tell whether it is here.'],
      ['git', 'failed', 'Ferretry could not tell whether it is here.'],
    ]);
  });

  test('a program was started, the Nix part never answered, and it is still not there: the tool says the install ran but it is still missing', async () => {
    const w = world({ root: () => ['@@begin', '@@start tmux', '@@end'] });
    const job = await finished(w.job, await w.job.start([...tools], BY, undefined, 'nix'));
    const tmux = job.tools.find(tool => tool.id === 'tmux');
    expect(tmux?.state).toBe('failed');
    expect(tmux?.why).toBe(
      'The install ran, but this program is still not on the computer. The line below is yours to run.',
    );
  });
});

describe('the two presses: the first is the root run alone, the second needs no password', () => {
  test('press 1 (step nix): ONE sudo carries Nix and Chrome, no person run, no link; the programs Nix carries are left for press 2', async () => {
    const w = world({ privilege: 'asks', root: goodRoot, person: goodPerson, thereAfterRoot: true });
    const job = await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, 'pw', 'nix', 'nix'));
    expect(w.runs.map(run => run.program)).toEqual(['/usr/bin/sudo']);
    expect(w.runs[0]?.text).toContain('flock -n 9');
    expect(w.calls).toEqual(['choose:nix', 'download', 'note:began', 'note:done', 'cleanup']);
    expect(job.nix).toEqual({ state: 'ready' });
    expect(job.tools.map(tool => [tool.id, tool.state])).toEqual([['chrome', 'here']]);
  });

  test('press 2 after it: no password, root is not even asked, ONE person run, everything is here', async () => {
    const w = world({ privilege: 'asks', root: goodRoot, person: goodPerson, thereAfterRoot: true });
    await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, 'pw', 'nix', 'nix'));
    const askedAfterFirst = w.installerAsked.privilege;
    const second = await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, undefined, 'nix'));
    expect(w.installerAsked.privilege).toBe(askedAfterFirst);
    expect(w.runs.map(run => run.program)).toEqual(['/usr/bin/sudo', '/bin/sh']);
    expect(w.runs[1]?.text).toContain('profile install');
    expect(w.runs[1]?.text).not.toContain('flock');
    expect(second.nix).toBeUndefined();
    expect(second.tools.map(tool => [tool.id, tool.state])).toEqual([
      ['tmux', 'here'],
      ['git', 'here'],
      ['chrome', 'here'],
    ]);
    expect(w.calls).toContain('switch');
  });

  test('press 1 when Nix does not come: the same root run took the programs by the system manager, ONE sudo, ONE fixed sentence', async () => {
    const w = world({
      privilege: 'asks',
      root: programs => {
        programs.add('tmux');
        programs.add('git');
        programs.add('google-chrome');
        return [
          '@@begin',
          '@@nix left-out installer',
          '@@start tmux',
          '@@ok tmux',
          '@@start git',
          '@@ok git',
          '@@start chrome',
          '@@ok chrome',
          '@@end',
        ];
      },
    });
    const job = await finished(w.job, await w.job.start(['tmux', 'git', 'chrome'], BY, 'pw', 'nix', 'nix'));
    expect(w.runs.map(run => run.program)).toEqual(['/usr/bin/sudo']);
    expect(job.nix?.state).toBe('left-out');
    expect(job.tools.map(tool => [tool.id, tool.state])).toEqual([
      ['tmux', 'here'],
      ['git', 'here'],
      ['chrome', 'here'],
    ]);
    expect(w.calls).not.toContain('switch');
  });

  test('step nix where Nix is there already is as if absent: one press, no root, the programs come', async () => {
    const w = world({ there: true, person: goodPerson });
    const job = await finished(w.job, await w.job.start(['tmux', 'git'], BY, undefined, 'nix', 'nix'));
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]?.text).not.toContain('flock');
    expect(job.tools.every(tool => tool.state === 'here')).toBe(true);
  });
});
