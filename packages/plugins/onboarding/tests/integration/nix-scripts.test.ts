// The real shell texts of the Nix way (link switch, way-back link, limit around each program), run in a temp folder. Integration tier: real processes.
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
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
import { LINK_SCRIPT } from '../../daemon/adapters/nix-gear.ts';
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
