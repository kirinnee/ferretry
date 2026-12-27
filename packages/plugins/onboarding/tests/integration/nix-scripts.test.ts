// The real shell texts of the Nix way (link switch, way-back link, limit around each program), run in a temp folder. Integration tier: real processes.
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  rmSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolId } from '../../contract/index.ts';
import { LINK_SCRIPT, nixGear } from '../../daemon/adapters/nix-gear.ts';
import { NIX_INSTALLERS, pinFolder } from '../../daemon/lib/nix-pin.ts';
import { GUARDED_MKDIR, personScriptFor } from '../../daemon/lib/nix-recipes.ts';

const profile = (root: string, name: string, programs: string[]): string => {
  const dir = join(root, name, 'bin');
  mkdirSync(dir, { recursive: true });
  for (const program of programs) {
    writeFileSync(join(dir, program), '#!/bin/sh\n');
    chmodSync(join(dir, program), 0o755);
  }
  return join(root, name);
};
const link = (profileDir: string, now: string, home: string, path = '/usr/bin:/bin') =>
  Bun.spawnSync(['sh', '-c', LINK_SCRIPT, 'link', profileDir, now], { env: { PATH: path, HOME: home } });

describe('the link switch (real sh, a temp folder)', () => {
  test('the first move makes the link; a bigger new profile moves it', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const a = profile(root, 'a', ['tmux']);
    const b = profile(root, 'b', ['tmux', 'git']);
    const now = join(root, 'now');
    expect(link(a, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(a);
    expect(link(b, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(b);
  });

  test('old profile with git and tmux, new one with only fonts: exit 3 and the link stays', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const old = profile(root, 'old', ['tmux', 'git']);
    const fonts = profile(root, 'new', ['fc-list']);
    const now = join(root, 'now');
    symlinkSync(old, now);
    expect(link(fonts, now, root).exitCode).toBe(3);
    expect(readlinkSync(now)).toBe(old);
  });

  test('an empty now/bin (the star stays a star) does not block the move', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const empty = profile(root, 'empty', []);
    const next = profile(root, 'next', ['tmux']);
    const now = join(root, 'now');
    symlinkSync(empty, now);
    expect(link(next, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(next);
  });
});

describe('the way back (real sh)', () => {
  test('a tmux found only inside now/bin (it is on the daemon path) still gets the ~/.local/bin link', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixback-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const a = profile(root, 'a', ['tmux']);
    const now = join(root, 'now');
    expect(link(a, now, home, `${now}/bin:/usr/bin:/bin`).exitCode).toBe(0);
    expect(readlinkSync(join(home, '.local/bin/tmux'))).toBe(`${now}/bin/tmux`);
  });

  test('a tmux elsewhere on the path means no link is made', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixback-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const own = profile(root, 'own', ['tmux']);
    const a = profile(root, 'a', ['tmux']);
    const now = join(root, 'now');
    expect(link(a, now, home, `${own}/bin:${now}/bin:/usr/bin:/bin`).exitCode).toBe(0);
    expect(() => readlinkSync(join(home, '.local/bin/tmux'))).toThrow();
  });
});

describe('the way back for git (real sh)', () => {
  test('git gets its ~/.local/bin link exactly as tmux does, only when none is found', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixgit-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const a = profile(root, 'a', ['tmux', 'git']);
    const now = join(root, 'now');
    expect(link(a, now, home, `${now}/bin:/usr/bin:/bin`).exitCode).toBe(0);
    expect(readlinkSync(join(home, '.local/bin/git'))).toBe(`${now}/bin/git`);
    expect(readlinkSync(join(home, '.local/bin/tmux'))).toBe(`${now}/bin/tmux`);
  });
  test('a git the person has elsewhere means no link', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixgit-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const own = profile(root, 'own', ['git']);
    const a = profile(root, 'a', ['tmux', 'git']);
    const now = join(root, 'now');
    expect(link(a, now, home, `${own}/bin:${now}/bin:/usr/bin:/bin`).exitCode).toBe(0);
    expect(() => readlinkSync(join(home, '.local/bin/git'))).toThrow();
    expect(readlinkSync(join(home, '.local/bin/tmux'))).toBe(`${now}/bin/tmux`);
  });
});

describe('the limit around each program (real sh, a stand-in nix)', () => {
  const run = (nixBody: string, ids: readonly ToolId[], limit: number) => {
    const home = mkdtempSync(join(tmpdir(), 'nixlimit-'));
    const bin = join(home, '.nix-profile/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'nix'), `#!/bin/sh\necho x >> "${home}/calls"\n${nixBody}\n`);
    chmodSync(join(bin, 'nix'), 0o755);
    const text = personScriptFor(`${home}/.ferretry`, ids, limit) ?? '';
    const started = Date.now();
    const got = Bun.spawnSync(['sh', '-c', text], { env: { PATH: '/usr/bin:/bin', HOME: home }, timeout: 60_000 });
    const calls = existsSync(join(home, 'calls'))
      ? readFileSync(join(home, 'calls'), 'utf8').split('\n').filter(Boolean).length
      : 0;
    return { out: got.stdout.toString(), calls, seconds: (Date.now() - started) / 1000 };
  };

  test('a nix that hangs ends at the limit, is not tried twice, says timeout, and the rest are named at once', () => {
    const got = run('sleep 300', ['tmux', 'git'], 2);
    expect(got.seconds).toBeLessThan(30);
    expect(got.calls).toBe(1);
    expect(got.out).toContain('@@timeout tmux');
    expect(got.out).toContain('@@failed tmux');
    expect(got.out).toContain('@@timeout git');
    expect(got.out).toContain('@@end');
  });

  test('a nix that fails at once is tried twice, as before, and says no timeout', () => {
    const got = run('exit 1', ['tmux'], 30);
    expect(got.calls).toBe(2);
    expect(got.out).toContain('@@failed tmux');
    expect(got.out).not.toContain('@@timeout');
  });
});

describe('going back moves the Ferretry home away: the link and the program still work (real sh)', () => {
  test('the profile lives outside ~/.ferretry, so renaming that folder away leaves ~/.local/bin/tmux running', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixaway-'));
    const home = join(root, 'home');
    mkdirSync(join(home, '.ferretry'), { recursive: true });
    const data = join(home, '.local/share/ferretry/nix');
    const a = profile(data, 'pin', ['tmux', 'git']);
    const now = join(data, 'now');
    expect(link(join(a, ''), now, home, `${now}/bin:/usr/bin:/bin`).exitCode).toBe(0);
    // going back: the Ferretry home is moved away and an older copy put in its place
    renameSync(join(home, '.ferretry'), join(home, '.ferretry-newer-1'));
    mkdirSync(join(home, '.ferretry'));
    expect(readlinkSync(join(home, '.local/bin/tmux'))).toBe(`${now}/bin/tmux`);
    expect(existsSync(join(home, '.local/bin/tmux'))).toBe(true);
    expect(realpathSync(join(home, '.local/bin/git'))).toBe(join(a, 'bin/git'));
    expect(realpathSync(join(home, '.local/bin/tmux'))).toBe(join(a, 'bin/tmux'));
  });
});

describe('our own folders are made by the person, never through a link (real sh)', () => {
  const mk = (home: string, dirs: string[]) =>
    Bun.spawnSync(['sh', '-c', `${GUARDED_MKDIR}\nmk ${dirs.map(dir => `'${dir}'`).join(' ')}`], {
      env: { PATH: '/usr/bin:/bin', HOME: home },
    });

  test('made with mode 700, parents included', () => {
    const home = mkdtempSync(join(tmpdir(), 'nixmk-'));
    const base = join(home, '.local/share/ferretry');
    expect(mk(home, [base, join(base, 'nix')]).exitCode).toBe(0);
    expect(statSync(join(base, 'nix')).mode & 0o777).toBe(0o700);
  });

  test('a part that is a link to somebody else’s place: refused, nothing followed, nothing repaired', () => {
    const home = mkdtempSync(join(tmpdir(), 'nixmk-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'nixelse-'));
    mkdirSync(join(home, '.local/share'), { recursive: true });
    symlinkSync(elsewhere, join(home, '.local/share/ferretry'));
    const base = join(home, '.local/share/ferretry');
    expect(mk(home, [base, join(base, 'nix')]).exitCode).toBe(4);
    expect(existsSync(join(elsewhere, 'nix'))).toBe(false);
    expect(lstatSync(base).isSymbolicLink()).toBe(true);
  });

  test("a link ABOVE our folders is fine when it leads to the person's own folder; not when others can write there", () => {
    const home = mkdtempSync(join(tmpdir(), 'nixmk-'));
    const mine = mkdtempSync(join(tmpdir(), 'nixmine-'));
    chmodSync(mine, 0o700);
    mkdirSync(join(home, '.local'), { recursive: true });
    symlinkSync(mine, join(home, '.local/share'));
    const base = join(home, '.local/share/ferretry');
    expect(mk(home, [base, join(base, 'nix')]).exitCode).toBe(0);
    expect(existsSync(join(mine, 'ferretry/nix'))).toBe(true);
    const open = mkdtempSync(join(tmpdir(), 'nixopen-'));
    chmodSync(open, 0o777);
    const home2 = mkdtempSync(join(tmpdir(), 'nixmk-'));
    mkdirSync(join(home2, '.local'), { recursive: true });
    symlinkSync(open, join(home2, '.local/share'));
    expect(mk(home2, [join(home2, '.local/share/ferretry')]).exitCode).toBe(4);
  });

  test('a part that is a file: refused', () => {
    const home = mkdtempSync(join(tmpdir(), 'nixmk-'));
    mkdirSync(join(home, '.local/share'), { recursive: true });
    writeFileSync(join(home, '.local/share/ferretry'), 'x');
    expect(mk(home, [join(home, '.local/share/ferretry')]).exitCode).toBe(4);
  });
});

describe('the safe-folder question (real sh, stand-ins for id, getent and find)', () => {
  // The group name of a folder made in the temp area is the test machine's own; the stand-in id says the person is named like it.
  const run = (opts: {
    mode?: number;
    members?: string;
    brokenFind?: boolean;
    person?: string;
    ownFolderMode?: number;
    noLocal?: boolean;
    umask?: string;
  }) => {
    const home = mkdtempSync(join(tmpdir(), 'nixsafe-'));
    const group = Bun.spawnSync(['stat', '-c', '%G', home]).stdout.toString().trim();
    const fake = join(home, 'fakebin');
    mkdirSync(fake);
    const script = (name: string, body: string) => {
      writeFileSync(join(fake, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(fake, name), 0o755);
    };
    script('id', `case "$1" in -gn) echo '${group}';; -un) echo '${opts.person ?? group}';; esac`);
    script('getent', `echo '${group}:x:1000:${opts.members ?? ''}'`);
    if (opts.brokenFind === true) script('find', 'exit 1');
    const share = join(home, '.local/share');
    if (opts.noLocal !== true) {
      mkdirSync(share, { recursive: true });
      chmodSync(share, opts.mode ?? 0o755);
    }
    const base = join(share, 'ferretry');
    if (opts.ownFolderMode !== undefined) {
      mkdirSync(base, { recursive: true });
      chmodSync(base, opts.ownFolderMode);
    }
    const got = Bun.spawnSync(
      ['sh', '-c', `umask ${opts.umask ?? '022'}\n${GUARDED_MKDIR}\nmk '${base}' '${base}/nix'`],
      {
        env: { PATH: `${fake}:/usr/bin:/bin`, HOME: home },
      },
    );
    return {
      code: got.exitCode,
      made: existsSync(join(base, 'nix')),
      mode: existsSync(join(base, 'nix')) ? statSync(join(base, 'nix')).mode & 0o777 : 0,
    };
  };

  test('755 above: made, mode 700', () => {
    expect(run({})).toMatchObject({ code: 0, made: true, mode: 0o700 });
  });
  test('775 above with the person’s own group (Ubuntu’s normal, nobody else in it): made', () => {
    expect(run({ mode: 0o775 }).code).toBe(0);
  });
  test('775 above, the group is not named like the person: refused', () => {
    expect(run({ mode: 0o775, person: 'somebody-else' }).code).toBe(4);
  });
  test('775 above, own group with a second member: refused', () => {
    expect(run({ mode: 0o775, members: 'bob' }).code).toBe(4);
  });
  test('777 above: refused', () => {
    expect(run({ mode: 0o777 }).code).toBe(4);
  });
  test('our own folder is there already at 777: refused, the same answer', () => {
    expect(run({ ownFolderMode: 0o777 }).code).toBe(4);
  });
  test('a find that fails (stand-in): refused, "could not look" is no', () => {
    expect(run({ brokenFind: true }).code).toBe(4);
  });
  test('no ~/.local at all with umask 002: made (private) and used', () => {
    expect(run({ noLocal: true, umask: '002' })).toMatchObject({ code: 0, made: true });
  });
});

// THE GEAR OVER A SPAWN THAT REALLY RUNS sh: HOME is a temp folder, uname / nix / df are stand-ins first on the path, the state and the fetch are in memory.
describe('the Nix gear over a really running sh', () => {
  interface Spawned {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  }
  const setup = (
    opts: {
      arch?: string;
      nix?: 'answers' | 'none';
      df?: string;
      held?: 'default' | 'other' | 'throws';
      spawnThrows?: boolean | 'have';
      fetch?: () => Promise<Response>;
      platform?: string;
    } = {},
  ) => {
    const home = mkdtempSync(join(tmpdir(), 'nixgear-'));
    const fake = join(home, 'fakebin');
    mkdirSync(fake);
    const stand = (name: string, body: string) => {
      writeFileSync(join(fake, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(fake, name), 0o755);
    };
    stand('uname', `echo '${opts.arch ?? 'x86_64'}'`);
    if (opts.nix !== 'none') stand('nix', 'echo "nix (Nix) 2.36.1"');
    if (opts.df !== undefined)
      stand('df', `printf '%s\\n' 'Filesystem 1K-blocks Used Available Use% Mounted' '${opts.df}'`);
    let note: unknown;
    const fetches: string[] = [];
    const gear = nixGear({
      spawn: {
        run: async (
          program: string,
          args: readonly string[],
          o: { env?: Record<string, string>; stdin?: Uint8Array },
        ) => {
          if (opts.spawnThrows === true || (opts.spawnThrows === 'have' && args[2] === 'have'))
            throw new Error('no spawn');
          const proc = Bun.spawn([program, ...args], {
            env: { PATH: `${fake}:/usr/bin:/bin`, HOME: home, ...(o.env ?? {}) },
            stdin: o.stdin ?? 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          });
          const [stdout, stderr, exitCode] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          return { exitCode, stdout, stderr } satisfies Spawned as never;
        },
      },
      paths: {
        stateHomeHolding: async () => {
          if (opts.held === 'throws') throw new Error('kernel gone');
          return opts.held === 'other' ? `${home}/elsewhere` : `${home}/.ferretry`;
        },
      } as never,
      fetch: {
        request: async (url: string) => {
          fetches.push(url);
          return (opts.fetch ?? (async () => new Response(new Uint8Array(0))))();
        },
      } as never,
      state: {
        read: async () => ({ ok: true, value: note }),
        update: async (_key: unknown, change: (current: unknown) => unknown) => {
          note = change(note);
          return { ok: true };
        },
      } as never,
      platform: opts.platform ?? 'linux',
      home: () => home,
      now: () => '2026-12-27T00:00:00Z',
    });
    return { home, gear, fetches, noteNow: () => note, data: `${home}/.local/share/ferretry/nix` };
  };
  const installerBytes = (arch: 'x64' | 'arm64' = 'x64') =>
    NIX_INSTALLERS[arch === 'x64' ? 'linux-x64' : 'linux-arm64'];

  test('probe: a Nix that answers, the CPU, the free room; half, odd free number and a spawn that throws are told', async () => {
    const answers = await setup({ df: '/dev/x 100 10 5000 10% /' }).gear.probe(false);
    expect(answers.nixAnswers).toMatch(/^\d+\.\d+/);
    expect(answers.arch).toBe('x64');
    expect(answers.freeBytes).toBe(5000 * 1024);
    expect(answers.chromeMissing).toBe(false);
    const odd = await setup({ df: '/dev/x 100 10', arch: 'aarch64' }).gear.probe(true);
    expect(odd.freeBytes).toBeUndefined();
    expect(odd.arch).toBe('arm64');
    expect(odd.chromeMissing).toBe(true);
    const thrown = await setup({ spawnThrows: true }).gear.probe(true);
    expect(thrown.nixAnswers).toBeUndefined();
    expect(thrown.freeBytes).toBeUndefined();
  });

  test('target: x64 and arm64 name their own installer file, an unknown CPU none; a throwing uname is unknown', async () => {
    const x64 = await setup().gear.target();
    expect(x64?.installer.file).toBe(installerBytes('x64').file);
    expect(x64?.path.endsWith(`/nix/download/${installerBytes('x64').file}`)).toBe(true);
    expect((await setup({ arch: 'aarch64' }).gear.target())?.installer.file).toBe(installerBytes('arm64').file);
    expect(await setup({ arch: 'riscv64' }).gear.target()).toBeUndefined();
    expect(await setup({ spawnThrows: true }).gear.target()).toBeUndefined();
  });

  test('dataHome: the default home gives the data folder; another home or a throwing kernel gives none, and nothing is offered', async () => {
    const mine = setup();
    expect(await mine.gear.dataHome()).toBe(`${mine.home}/.local/share/ferretry`);
    for (const held of ['other', 'throws'] as const) {
      const w = setup({ held });
      expect(await w.gear.dataHome()).toBeUndefined();
      expect(await w.gear.target()).toBeUndefined();
      expect(await w.gear.folderOk()).toBe(false);
      expect(await w.gear.download()).toBeUndefined();
      expect(await w.gear.switchLink()).toBe('failed');
      await w.gear.fontsLink();
      await w.gear.cleanup();
    }
  });

  test('folderOk: made as the person (700), refused when the world can write above, false when sh cannot run', async () => {
    const ok = setup();
    mkdirSync(join(ok.home, '.local/share'), { recursive: true });
    expect(await ok.gear.folderOk()).toBe(true);
    expect(statSync(ok.data).mode & 0o777).toBe(0o700);
    const open = setup();
    mkdirSync(join(open.home, '.local/share'), { recursive: true });
    chmodSync(join(open.home, '.local/share'), 0o777);
    expect(await open.gear.folderOk()).toBe(false);
    expect(await setup({ spawnThrows: true }).gear.folderOk()).toBe(false);
  });

  test('download: written 0600 as the person; there with its size it is not fetched again; not ok, a wrong size, a throwing fetch and a refused folder give none', async () => {
    const file = installerBytes('x64');
    const good = setup({ fetch: async () => new Response(new Uint8Array(file.bytes)) });
    const got = await good.gear.download();
    expect(got?.path).toBe(`${good.data}/download/${file.file}`);
    expect(statSync(got?.path ?? '').size).toBe(file.bytes);
    expect(statSync(got?.path ?? '').mode & 0o777).toBe(0o600);
    expect(good.fetches).toHaveLength(1);
    await good.gear.download();
    expect(good.fetches).toHaveLength(1);
    await good.gear.cleanup();
    expect(existsSync(got?.path ?? '')).toBe(false);
    expect(await setup({ fetch: async () => new Response('no', { status: 503 }) }).gear.download()).toBeUndefined();
    expect(await setup({ fetch: async () => new Response(new Uint8Array(3)) }).gear.download()).toBeUndefined();
    expect(
      await setup({
        fetch: async () => {
          throw new Error('offline');
        },
      }).gear.download(),
    ).toBeUndefined();
    const refused = setup({ fetch: async () => new Response(new Uint8Array(file.bytes)) });
    mkdirSync(join(refused.home, '.local/share'), { recursive: true });
    chmodSync(join(refused.home, '.local/share'), 0o777);
    expect(await refused.gear.download()).toBeUndefined();
    expect(existsSync(refused.data)).toBe(false);
    expect(await setup({ arch: 'riscv64' }).gear.download()).toBeUndefined();
    // the look for a file already there cannot run: the file is asked for again, and still arrives
    const unasked = setup({ spawnThrows: 'have', fetch: async () => new Response(new Uint8Array(file.bytes)) });
    expect((await unasked.gear.download())?.path).toBe(`${unasked.data}/download/${file.file}`);
    expect(unasked.fetches).toHaveLength(1);
  });

  test('switchLink: moved to the profile, lost when the old profile had a program the new lacks, failed when sh cannot run; fontsLink and the note', async () => {
    const w = setup();
    const root = w.data;
    profile(root, `${pinFolder()}/x`, []); // the pin folder exists
    const mine = profile(join(root, pinFolder()), 'profile', ['tmux']);
    expect(mine).toBe(join(root, pinFolder(), 'profile'));
    expect(await w.gear.switchLink()).toBe('moved');
    expect(realpathSync(join(root, 'now'))).toBe(realpathSync(mine));
    await w.gear.fontsLink();
    expect(readlinkSync(join(w.home, '.local/share/fonts/nix'))).toBe(`${root}/now/share/fonts`);
    // an older profile held a program that the new one lacks: the link stays where it was
    const older = profile(root, 'older', ['tmux', 'zsh']);
    rmLink(join(root, 'now'));
    symlinkSync(older, join(root, 'now'));
    expect(await w.gear.switchLink()).toBe('lost');
    expect(realpathSync(join(root, 'now'))).toBe(realpathSync(older));
    expect(await setup({ spawnThrows: true }).gear.switchLink()).toBe('failed');
  });

  test('choose and note are stored; the probe reads them back', async () => {
    const w = setup();
    await w.gear.choose('nix');
    await w.gear.note('began');
    await w.gear.note('done');
    const probe = await w.gear.probe(false);
    expect(probe.chosen).toBe('nix');
    expect(probe.note).toBe('done');
    expect(w.noteNow()).toMatchObject({ chosen: 'nix', installed: { state: 'done' } });
  });
});

const rmLink = (path: string): void => rmSync(path, { force: true });
