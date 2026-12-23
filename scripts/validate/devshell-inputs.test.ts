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
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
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
const folder = (directory: string, cache: string, env: Record<string, string> = {}) => {
  const result = sh(directory, `bash ${owner}`, { FY_DEVSHELL_SRC_DIR: cache, ...env });
  if (result.status !== 0) throw new Error(`devshell-source failed: ${result.err}`);
  return result.out;
};
const folders = (cache: string): string[] => readdirSync(cache).filter(name => /^[0-9a-f]{40}$/.test(name));

describe('scripts/local/devshell-source.sh', () => {
  test('the list is flake.nix, flake.lock and the tracked files under nix/, nothing else', () => {
    const directory = checkout();
    const listed = sh(directory, `bash ${owner} --list`).out.split('\n').sort();
    expect(listed).toEqual(['flake.lock', 'flake.nix', 'nix/git-hooks/install.sh', 'nix/shells.nix']);
  });

  test('the list leaves out a tracked file that is gone from the working tree', () => {
    const directory = checkout();
    rmSync(join(directory, 'nix/shells.nix'));
    expect(sh(directory, `bash ${owner} --list`).out.split('\n')).not.toContain('nix/shells.nix');
  });

  test('the folder holds exactly the inputs, byte for byte, and keeps the executable bit', () => {
    const directory = checkout();
    const cache = cacheOf();
    const path = folder(directory, cache);
    expect(sh(path, 'find . -type f | sort').out.split('\n')).toEqual([
      './flake.lock',
      './flake.nix',
      './nix/git-hooks/install.sh',
      './nix/shells.nix',
    ]);
    expect(readFileSync(join(path, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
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

  test('two checkouts with the same inputs share one folder and add nothing', () => {
    const cache = cacheOf();
    const a = folder(checkout(), cache);
    const b = folder(checkout({ 'packages/b/src/other.ts': 'export {};\n', 'README.md': 'other\n' }), cache);
    expect(b).toBe(a);
    expect(folders(cache)).toHaveLength(1);
  });

  test('a folder missing a file, edited by hand or carrying an extra file is replaced, never used', () => {
    const directory = checkout();
    const cache = cacheOf();
    const path = folder(directory, cache);

    rmSync(join(path, 'nix/shells.nix'));
    expect(folder(directory, cache)).toBe(path);
    expect(readFileSync(join(path, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');

    writeFileSync(join(path, 'flake.nix'), 'tampered\n');
    expect(folder(directory, cache)).toBe(path);
    expect(readFileSync(join(path, 'flake.nix'), 'utf8')).toBe('{ outputs = _: { }; }\n');

    writeFileSync(join(path, 'nix/extra.nix'), '{ }\n');
    expect(folder(directory, cache)).toBe(path);
    expect(existsSync(join(path, 'nix/extra.nix'))).toBe(false);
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

  test('eight checkouts entering at once end with one folder, all agreeing, and no temporary folder left', async () => {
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
    expect(readdirSync(cache).filter(name => name.startsWith('.new.'))).toEqual([]);
  });

  test('a path a flake URL cannot carry is refused', () => {
    const directory = checkout();
    const result = sh(directory, `bash ${owner}`, { FY_DEVSHELL_SRC_DIR: join(cacheOf(), 'a b') });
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
      `git -c user.name=t -c user.email=t@example.invalid commit -q -m init && git worktree add -q ${other}`,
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
});

describe('.envrc', () => {
  /** Run the real .envrc in bash with direnv's functions stood in for, printing the calls it made. */
  function envrc(fakeScript: string): string {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    writeFileSync(join(directory, owner), fakeScript);
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    const shims =
      'watch_file() { echo "watch_file $*"; }; use() { echo "use $*"; }; log_error() { echo "log_error $*"; }\n';
    return sh(directory, `${shims} source ./.envrc`).out;
  }

  test('builds the shell from the small folder and watches exactly the listed files', () => {
    const out = envrc(
      '#!/usr/bin/env bash\nif [ "${1:-}" = --list ]; then printf "flake.nix\\nflake.lock\\nnix/a.nix\\n"; else echo /cache/abc; fi\n',
    );
    expect(out).toContain('watch_file flake.nix flake.lock nix/a.nix');
    expect(out).toContain('use flake path:/cache/abc');
    expect(out).not.toContain('log_error');
  });

  test('falls back to plain use flake, and says so, when the script fails', () => {
    const out = envrc('#!/usr/bin/env bash\necho broken >&2\nexit 1\n');
    expect(out).toContain('log_error devshell-source.sh failed');
    expect(out).toMatch(/^use flake$/m);
    expect(out).toContain('watch_file flake.nix flake.lock');
  });
});

describe('scripts/validate/devshell-inputs.sh', () => {
  test(
    'this checkout passes: its input list is complete',
    () => {
      const result = Bun.spawnSync(['bash', gate]);
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads a file outside the list is red, naming the list',
    () => {
      const directory = mkdtempSync(join(tmpdir(), 'devshell-gate-'));
      scratch.push(directory);
      cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
      cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
      cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
      mkdirSync(join(directory, 'scripts/local'), { recursive: true });
      mkdirSync(join(directory, 'scripts/validate'), { recursive: true });
      cpSync(join(repository, owner), join(directory, owner));
      cpSync(gate, join(directory, 'scripts/validate/devshell-inputs.sh'));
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
      const git = sh(directory, 'git init -q . && git add --all');
      expect(git.status).toBe(0);
      const result = Bun.spawnSync(['bash', join(directory, 'scripts/validate/devshell-inputs.sh')], {
        cwd: directory,
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('scripts/local/devshell-source.sh');
    },
    EVALUATION_MS,
  );
});
