import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repository = join(import.meta.dir, '../..');
const owner = 'scripts/local/devshell-source.sh';
const gate = join(repository, 'scripts/validate/devshell-inputs.sh');
const scratch: string[] = [];
afterAll(() => {
  // A finished folder is read-only: give the write bit back before removing it.
  for (const directory of scratch) {
    Bun.spawnSync(['chmod', '-R', 'u+w', directory]);
    rmSync(directory, { recursive: true, force: true });
  }
});

// A case that evaluates a flake is a few seconds of Nix, not a unit of work for bun's default 5 s.
const EVALUATION_MS = 120_000;

const sh = (cwd: string, script: string, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync(['bash', '-c', script], { cwd, env: { ...process.env, ...env } });
  return { status: result.exitCode, out: result.stdout.toString().trim(), err: result.stderr.toString() };
};

/** A throwaway git checkout holding the owner script, a flake.nix, a flake.lock and a few nix files, plus files that are NOT inputs. */
function checkout(extra: Readonly<Record<string, string>> = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'devshell-source-'));
  scratch.push(directory);
  const files: Record<string, string> = {
    'flake.nix': '{ outputs = _: { }; }\n',
    'flake.lock': '{}\n',
    'nix/shells.nix': '{ }\n',
    'nix/git-hooks/install.sh': '#!/usr/bin/env bash\ntrue\n',
    'README.md': 'not an input\n',
    'packages/a/src/index.ts': 'export {};\n',
    ...extra,
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(directory, file, '..'), { recursive: true });
    writeFileSync(join(directory, file), content);
  }
  chmodSync(join(directory, 'nix/git-hooks/install.sh'), 0o755);
  mkdirSync(join(directory, 'scripts/local'), { recursive: true });
  cpSync(join(repository, owner), join(directory, owner));
  const git = sh(directory, 'git init -q . && git add --all');
  if (git.status !== 0) throw new Error(`git setup failed: ${git.err}`);
  return directory;
}

const cacheOf = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'devshell-cache-'));
  scratch.push(directory);
  return directory;
};
const run = (directory: string, cache: string, env: Record<string, string> = {}) =>
  sh(directory, `bash ${owner}`, { FY_DEVSHELL_SRC_DIR: cache, ...env });
const folder = (directory: string, cache: string, env: Record<string, string> = {}) => {
  const result = run(directory, cache, env);
  if (result.status !== 0) throw new Error(`devshell-source failed: ${result.err}`);
  return result.out;
};
const folders = (cache: string): string[] => readdirSync(cache).filter(name => /^[0-9a-f]{40}$/.test(name));
/** Make a finished (read-only) folder writable, as a person editing it by hand would have to. */
const unlock = (path: string) => sh(path, 'chmod -R u+w .');

describe('scripts/local/devshell-source.sh', () => {
  test('the list is flake.nix, flake.lock and the tracked files under nix/, nothing else', () => {
    const directory = checkout();
    const listed = sh(directory, `bash ${owner} --list`).out.split('\n').sort();
    expect(listed).toEqual(['flake.lock', 'flake.nix', 'nix/git-hooks/install.sh', 'nix/shells.nix']);
  });

  test('the list does not depend on the index: a new file counts untracked, staged and un-staged alike', () => {
    const directory = checkout();
    writeFileSync(join(directory, 'nix/new.nix'), '{ }\n');
    const list = () => sh(directory, `bash ${owner} --list`).out.split('\n');
    expect(list()).toContain('nix/new.nix');
    sh(directory, 'git add nix/new.nix');
    expect(list()).toContain('nix/new.nix');
    sh(directory, 'git rm -q --cached nix/shells.nix');
    expect(list()).toContain('nix/shells.nix');
    expect(list()).not.toContain('README.md');
  });

  test('--watch names the inputs, every directory holding one (so a new or restored file is seen) and the script itself', () => {
    const directory = checkout();
    const watched = sh(directory, `bash ${owner} --watch`).out.split('\n');
    for (const name of [
      'flake.nix',
      'flake.lock',
      'nix',
      'nix/git-hooks',
      'nix/git-hooks/install.sh',
      'nix/shells.nix',
      'scripts/local/devshell-source.sh',
    ]) {
      expect(watched).toContain(name);
    }
    expect(watched).not.toContain('README.md');
    expect(new Set(watched).size).toBe(watched.length);
  });

  test('a tracked input missing from the working tree is still LISTED (so restoring it re-runs .envrc) but not copied', () => {
    const directory = checkout();
    rmSync(join(directory, 'nix/shells.nix'));
    expect(sh(directory, `bash ${owner} --list`).out.split('\n')).toContain('nix/shells.nix');
    const path = folder(directory, cacheOf());
    expect(existsSync(join(path, 'nix/shells.nix'))).toBe(false);
    expect(existsSync(join(path, 'flake.nix'))).toBe(true);
  });

  test('the folder holds exactly the inputs, byte for byte, keeps the executable bit and is read-only', () => {
    const directory = checkout();
    const path = folder(directory, cacheOf());
    expect(sh(path, 'find . -type f | sort').out.split('\n')).toEqual([
      './flake.lock',
      './flake.nix',
      './nix/git-hooks/install.sh',
      './nix/shells.nix',
    ]);
    expect(readFileSync(join(path, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
    expect(statSync(join(path, 'flake.nix')).mode & 0o222).toBe(0);
  });

  test('a file that is not an input changes nothing; a changed input, a changed executable bit or a dirty edit names a new folder', () => {
    const directory = checkout();
    const cache = cacheOf();
    const first = folder(directory, cache);

    writeFileSync(join(directory, 'README.md'), 'edited\n');
    writeFileSync(join(directory, 'packages/a/src/index.ts'), 'export const a = 1;\n');
    expect(folder(directory, cache)).toBe(first);

    writeFileSync(join(directory, 'nix/shells.nix'), '{ } # comment\n');
    const second = folder(directory, cache);
    expect(second).not.toBe(first);

    writeFileSync(join(directory, 'flake.lock'), '{ "version": 7 }\n');
    const third = folder(directory, cache);
    expect([first, second]).not.toContain(third);

    chmodSync(join(directory, 'nix/git-hooks/install.sh'), 0o644);
    const fourth = folder(directory, cache);
    expect([first, second, third]).not.toContain(fourth);

    writeFileSync(join(directory, 'nix/shells.nix'), '{ }\n');
    writeFileSync(join(directory, 'flake.lock'), '{}\n');
    chmodSync(join(directory, 'nix/git-hooks/install.sh'), 0o755);
    expect(folder(directory, cache)).toBe(first);
  });

  test('the name hashes the RAW bytes: a git line-ending filter cannot make two different files share a folder', () => {
    const cache = cacheOf();
    const filters = { '.gitattributes': 'nix/** text eol=lf\n' };
    const lf = folder(checkout(filters), cache);
    const crlf = folder(checkout({ ...filters, 'nix/shells.nix': '{ }\r\n' }), cache);
    expect(crlf).not.toBe(lf);
    expect(readFileSync(join(crlf, 'nix/shells.nix'), 'utf8')).toBe('{ }\r\n');
    expect(readFileSync(join(lf, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');
  });

  test('two checkouts with the same inputs share one folder and add nothing', () => {
    const cache = cacheOf();
    const a = folder(checkout(), cache);
    const b = folder(checkout({ 'packages/b/src/other.ts': 'export {};\n', 'README.md': 'other\n' }), cache);
    expect(b).toBe(a);
    expect(folders(cache)).toHaveLength(1);
  });

  test('a folder missing a file, edited by hand or carrying an extra file, directory or symlink is replaced, never used', () => {
    const directory = checkout();
    const cache = cacheOf();
    const path = folder(directory, cache);
    const original = '{ outputs = _: { }; }\n';

    unlock(path);
    rmSync(join(path, 'nix/shells.nix'));
    expect(folder(directory, cache)).toBe(path);
    expect(readFileSync(join(path, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');

    unlock(path);
    writeFileSync(join(path, 'flake.nix'), 'tampered\n');
    expect(folder(directory, cache)).toBe(path);
    expect(readFileSync(join(path, 'flake.nix'), 'utf8')).toBe(original);

    unlock(path);
    writeFileSync(join(path, 'nix/extra.nix'), '{ }\n');
    mkdirSync(join(path, 'nix/emptydir'));
    symlinkSync('flake.nix', join(path, 'nix/link.nix'));
    expect(folder(directory, cache)).toBe(path);
    expect(sh(path, 'find . | sort').out.split('\n')).toEqual([
      '.',
      './flake.lock',
      './flake.nix',
      './nix',
      './nix/git-hooks',
      './nix/git-hooks/install.sh',
      './nix/shells.nix',
    ]);

    unlock(path);
    chmodSync(join(path, 'nix/git-hooks/install.sh'), 0o644);
    expect(folder(directory, cache)).toBe(path);
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
  });

  test('a half-written folder left beside the real ones is never named', () => {
    const directory = checkout();
    const cache = cacheOf();
    mkdirSync(join(cache, '.new.crashed'), { recursive: true });
    writeFileSync(join(cache, '.new.crashed/flake.nix'), 'half');
    const path = folder(directory, cache);
    expect(path).not.toContain('.new.');
    expect(readFileSync(join(path, 'flake.nix'), 'utf8')).toBe('{ outputs = _: { }; }\n');
  });

  test('eight checkouts entering at once end with one folder, all agreeing, and nothing nested or left over', async () => {
    const directories = Array.from({ length: 8 }, () => checkout());
    const cache = cacheOf();
    const runs = directories.map(async directory => {
      const child = Bun.spawn(['bash', owner], { cwd: directory, env: { ...process.env, FY_DEVSHELL_SRC_DIR: cache } });
      const code = await child.exited;
      return { code, out: (await new Response(child.stdout).text()).trim() };
    });
    const results = await Promise.all(runs);
    expect(results.map(result => result.code)).toEqual(Array(8).fill(0));
    expect(new Set(results.map(result => result.out)).size).toBe(1);
    expect(folders(cache)).toHaveLength(1);
    expect(readdirSync(cache).sort()).toEqual(folders(cache));
    expect(sh(results[0]?.out ?? '', 'find . -type f | wc -l').out).toBe('4');
  });

  test('eight checkouts repairing the same wrong folder at once leave one good folder', async () => {
    const cache = cacheOf();
    const first = checkout();
    const path = folder(first, cache);
    unlock(path);
    writeFileSync(join(path, 'flake.nix'), 'tampered\n');
    const directories = Array.from({ length: 8 }, () => checkout());
    const results = await Promise.all(
      directories.map(async directory => {
        const child = Bun.spawn(['bash', owner], {
          cwd: directory,
          env: { ...process.env, FY_DEVSHELL_SRC_DIR: cache },
        });
        return { code: await child.exited, out: (await new Response(child.stdout).text()).trim() };
      }),
    );
    expect(results.map(result => result.code)).toEqual(Array(8).fill(0));
    expect(readFileSync(join(path, 'flake.nix'), 'utf8')).toBe('{ outputs = _: { }; }\n');
    expect(sh(path, 'find . -type f | wc -l').out).toBe('4');
    expect(readdirSync(cache).filter(name => name.startsWith('.new.'))).toEqual([]);
  });

  test('a lock whose holder is dead is broken at once; a live holder that is too old is broken too; a live young one is waited for', async () => {
    const dead = Bun.spawn(['true']);
    await dead.exited;
    const lockOf = (cache: string, pid: number, minutes = 0) => {
      mkdirSync(join(cache, '.lock'));
      writeFileSync(join(cache, '.lock/pid'), `${pid}\n`);
      const when = new Date(Date.now() - minutes * 60_000);
      utimesSync(join(cache, '.lock'), when, when);
    };

    const a = cacheOf();
    lockOf(a, dead.pid);
    expect(run(checkout(), a, { FY_DEVSHELL_LOCK_WAIT: '5' }).status).toBe(0);
    expect(existsSync(join(a, '.lock'))).toBe(false);

    const b = cacheOf();
    lockOf(b, process.pid, 10);
    expect(run(checkout(), b, { FY_DEVSHELL_LOCK_WAIT: '5' }).status).toBe(0);

    const c = cacheOf();
    lockOf(c, process.pid, 0);
    const waited = run(checkout(), c, { FY_DEVSHELL_LOCK_WAIT: '1' });
    expect(waited.status).toBe(1);
    expect(waited.err).toContain('could not take');
    expect(existsSync(join(c, '.lock'))).toBe(true);
  });

  test('a lock directory with no process id is waited for while young and broken once a minute old', () => {
    const young = cacheOf();
    mkdirSync(join(young, '.lock'));
    expect(run(checkout(), young, { FY_DEVSHELL_LOCK_WAIT: '1' }).status).toBe(1);

    const old = cacheOf();
    mkdirSync(join(old, '.lock'));
    const when = new Date(Date.now() - 3 * 60_000);
    utimesSync(join(old, '.lock'), when, when);
    expect(run(checkout(), old, { FY_DEVSHELL_LOCK_WAIT: '5' }).status).toBe(0);
  });

  test('a hit puts back the read-only bit, and a restrictive umask changes neither the name nor the executable bit', () => {
    const directory = checkout();
    const cache = cacheOf();
    const path = folder(directory, cache);
    chmodSync(join(path, 'flake.nix'), 0o644);
    expect(folder(directory, cache)).toBe(path);
    expect(statSync(join(path, 'flake.nix')).mode & 0o222).toBe(0);

    const strict = sh(directory, `umask 077; bash ${owner}`, { FY_DEVSHELL_SRC_DIR: cache });
    expect(strict.status).toBe(0);
    expect(strict.out).toBe(path);
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
  });

  test('a directory above an input that is a symlink is refused, not followed', () => {
    const directory = checkout();
    mkdirSync(join(directory, 'elsewhere'));
    writeFileSync(join(directory, 'elsewhere/shells.nix'), '{ }\n');
    rmSync(join(directory, 'nix'), { recursive: true });
    symlinkSync('elsewhere', join(directory, 'nix'));
    const result = run(directory, cacheOf());
    expect(result.status).toBe(1);
  });

  test('a file name the list cannot carry, or a symlink input, fails loudly so .envrc falls back', () => {
    const spaced = run(checkout({ 'nix/a b.nix': '{ }\n' }), cacheOf());
    expect(spaced.status).toBe(1);
    expect(spaced.err).toContain('unsupported input file name');

    const linked = checkout();
    rmSync(join(linked, 'nix/shells.nix'));
    symlinkSync('../flake.nix', join(linked, 'nix/shells.nix'));
    sh(linked, 'git add --all');
    const result = run(linked, cacheOf());
    expect(result.status).toBe(1);
    expect(result.err).toContain('symlink');
  });

  test('a path a flake URL cannot carry is refused', () => {
    const directory = checkout();
    const result = run(directory, join(cacheOf(), 'a b'));
    expect(result.status).toBe(1);
    expect(result.err).toContain('cannot be written in a flake URL');
  });

  test('old folders go: the newest ones, recent ones and the one a live worktree points to stay', () => {
    const directory = checkout();
    const cache = cacheOf();
    const age = (name: string, days: number) => {
      const when = new Date(Date.now() - days * 86_400_000);
      utimesSync(join(cache, name), when, when);
    };
    const named = (n: number) => String(n).padStart(40, 'a');
    // 30 folders: 0 is the oldest. Ages 100 days down to 71.
    for (let n = 0; n < 30; n += 1) {
      mkdirSync(join(cache, named(n)));
      writeFileSync(join(cache, named(n), 'flake.nix'), 'x');
      age(named(n), 100 - n);
    }
    // A second live worktree of the same repository points at the oldest folder.
    const other = `${directory}-other`;
    scratch.push(other);
    const added = sh(
      directory,
      `git -c user.name=t -c user.email=t@example.invalid commit -q -m init && git worktree add -q '${other}'`,
    );
    expect(added.status).toBe(0);
    mkdirSync(join(other, '.direnv'), { recursive: true });
    writeFileSync(join(other, '.direnv/devshell-source'), `${join(cache, named(0))}\n`);
    // A fresh folder used 2 days ago, and a stale half-written one.
    mkdirSync(join(cache, named(99)));
    age(named(99), 2);
    mkdirSync(join(cache, '.new.old'));
    age('.new.old', 3);

    const path = folder(directory, cache, { FY_DEVSHELL_KEEP: '20', FY_DEVSHELL_KEEP_DAYS: '7' });
    const left = folders(cache);
    // Newest 20 by use (this one, folder 99, and 18 of the 30), plus the pointed-to oldest one, minus nothing recent.
    expect(left).toContain(named(0));
    expect(left).toContain(named(99));
    expect(left).toContain(path.slice(-40));
    for (let n = 12; n < 30; n += 1) expect(left).toContain(named(n));
    for (let n = 1; n < 11; n += 1) expect(left).not.toContain(named(n));
    expect(existsSync(join(cache, '.new.old'))).toBe(false);
  });

  test('records the folder this checkout uses, where a pruning run can see it', () => {
    const directory = checkout();
    const path = folder(directory, cacheOf());
    expect(readFileSync(join(directory, '.direnv/devshell-source'), 'utf8').trim()).toBe(path);
  });

  test('FY_DEVSHELL_POINTER=0 (the gate) leaves the live pointer alone and cleans nothing up', () => {
    const directory = checkout();
    const cache = cacheOf();
    const live = folder(directory, cache);
    writeFileSync(join(directory, 'nix/shells.nix'), '{ } # edited\n');
    const probe = folder(directory, cacheOf(), { FY_DEVSHELL_POINTER: '0' });
    expect(probe).not.toBe(live);
    expect(readFileSync(join(directory, '.direnv/devshell-source'), 'utf8').trim()).toBe(live);
  });
});

describe('.envrc', () => {
  /** Run the real .envrc in bash with direnv's functions stood in for, printing the calls it made in order. */
  function envrc(fakeScript: string): string[] {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    mkdirSync(join(directory, 'nix/sub'), { recursive: true });
    writeFileSync(join(directory, 'nix/sub/inner.nix'), '{ }\n');
    writeFileSync(join(directory, owner), fakeScript);
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    const shims = [
      'watch_file() { echo "watch_file $*"; }',
      'use() { echo "use $*"; }',
      'log_error() { echo "log_error $*"; }',
    ].join('\n');
    const result = sh(directory, `${shims}\nsource ./.envrc`);
    return result.out.split('\n').filter(line => line !== '');
  }
  const working =
    '#!/usr/bin/env bash\nif [ "${1:-}" = --watch ]; then printf "flake.nix\\nflake.lock\\nnix\\nnix/a.nix\\nscripts/local/devshell-source.sh\\n"; else echo /cache/abc; fi\n';

  test('watches what the owner names, then builds the shell from the small folder', () => {
    expect(envrc(working)).toEqual([
      'watch_file flake.nix flake.lock nix nix/a.nix scripts/local/devshell-source.sh',
      'use flake path:/cache/abc',
    ]);
  });

  test('registers the watches BEFORE it takes the folder, so an edit in between re-runs the file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-order-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    writeFileSync(
      join(directory, owner),
      `#!/usr/bin/env bash\necho "script \${1:-take}" >> "${directory}/order"\nif [ "\${1:-}" = --watch ]; then echo flake.nix; else echo /cache/abc; fi\n`,
    );
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    sh(
      directory,
      `watch_file() { echo watch >> "${directory}/order"; }; use() { :; }; log_error() { :; }; source ./.envrc`,
    );
    expect(readFileSync(join(directory, 'order'), 'utf8').trim().split('\n')).toEqual([
      'script --watch',
      'watch',
      'script take',
    ]);
  });

  test('falls back to plain use flake, and says so, when the script fails, still watching every nix file and directory', () => {
    const calls = envrc('#!/usr/bin/env bash\necho broken >&2\nexit 1\n');
    expect(calls[0]).toContain('log_error devshell-source.sh failed');
    expect(calls[1]).toBe(
      'watch_file flake.nix flake.lock scripts/local/devshell-source.sh nix nix/sub nix/sub/inner.nix',
    );
    expect(calls.at(-1)).toBe('use flake');
  });

  test('falls back when only the folder step fails', () => {
    const calls = envrc('#!/usr/bin/env bash\nif [ "${1:-}" = --watch ]; then echo flake.nix; else exit 1; fi\n');
    expect(calls[0]).toBe('watch_file flake.nix');
    expect(calls.at(-1)).toBe('use flake');
    expect(calls.some(line => line.startsWith('log_error'))).toBe(true);
  });
});

describe('scripts/validate/devshell-inputs.sh', () => {
  /** A copy of the real flake, nix/ and scripts, as a git checkout. */
  function flakeCheckout(): string {
    const directory = mkdtempSync(join(tmpdir(), 'devshell-gate-'));
    scratch.push(directory);
    cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
    cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
    cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    mkdirSync(join(directory, 'scripts/validate'), { recursive: true });
    cpSync(join(repository, owner), join(directory, owner));
    cpSync(gate, join(directory, 'scripts/validate/devshell-inputs.sh'));
    return directory;
  }
  const gateOf = (directory: string) =>
    Bun.spawnSync(['bash', join(directory, 'scripts/validate/devshell-inputs.sh')], { cwd: directory });

  test(
    'this checkout passes: its input list is complete for every system',
    () => {
      const result = Bun.spawnSync(['bash', gate]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain('x86_64-linux');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads a file outside the list is red, naming the list and the file',
    () => {
      const directory = flakeCheckout();
      // The shell now reads a file that is NOT an input.
      writeFileSync(join(directory, 'outside.txt'), 'not on the list\n');
      const shells = join(directory, 'nix/shells.nix');
      writeFileSync(
        shells,
        readFileSync(shells, 'utf8').replace(
          'inherit shellHook;',
          'shellHook = shellHook + builtins.readFile ../outside.txt;',
        ),
      );
      expect(readFileSync(shells, 'utf8')).toContain('outside.txt');
      expect(sh(directory, 'git init -q . && git add --all').status).toBe(0);
      // The modified shell is fine on its own: the full repository evaluates it...
      const full = sh(
        directory,
        'nix eval --no-write-lock-file --raw ".#devShells.$(nix eval --impure --raw --expr builtins.currentSystem).ci.drvPath"',
      );
      expect(full.status).toBe(0);
      // ...and the gate is red for exactly the missing file.
      const result = gateOf(directory);
      expect(result.exitCode).toBe(1);
      const err = result.stderr.toString();
      expect(err).toContain('does not evaluate from the small folder');
      expect(err).toContain('outside.txt');
      expect(err).toContain('scripts/local/devshell-source.sh');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads a listed-looking file whose content differs is red as a different derivation',
    () => {
      const directory = flakeCheckout();
      // An untracked-by-the-list file that exists in the full repository only, read optionally.
      writeFileSync(join(directory, 'optional.txt'), 'present\n');
      const shells = join(directory, 'nix/shells.nix');
      writeFileSync(
        shells,
        readFileSync(shells, 'utf8').replace(
          'inherit shellHook;',
          'shellHook = shellHook + (if builtins.pathExists ../optional.txt then "# present" else "");',
        ),
      );
      expect(sh(directory, 'git init -q . && git add --all').status).toBe(0);
      const result = gateOf(directory);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('different derivation');
    },
    EVALUATION_MS,
  );
});
