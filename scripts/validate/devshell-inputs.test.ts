import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const repository = join(import.meta.dir, '../..');
const owner = 'scripts/local/devshell-source.sh';
const gate = join(repository, 'scripts/validate/devshell-inputs.sh');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

// A case that evaluates a flake is a few seconds of Nix, not a unit of work for bun's default 5 s.
const EVALUATION_MS = 120_000;
const FLAKE = '{ outputs = _: { }; }\n';

const sh = (cwd: string, script: string) => {
  const result = Bun.spawnSync(['bash', '-c', script], { cwd });
  return { status: result.exitCode, out: result.stdout.toString().trim(), err: result.stderr.toString() };
};

/** A throwaway git checkout holding the owner script, a flake.nix, a flake.lock and nix files, plus files that are NOT inputs. */
function checkout(extra: Readonly<Record<string, string>> = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'devshell-source-'));
  scratch.push(directory);
  const files: Record<string, string> = {
    'flake.nix': FLAKE,
    'flake.lock': '{}\n',
    'nix/shells.nix': '{ }\n',
    'nix/git-hooks/install.sh': '#!/usr/bin/env bash\ntrue\n',
    'README.md': 'not an input\n',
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

const run = (directory: string, args = '') => sh(directory, `bash ${owner} ${args}`);
const folder = (directory: string) => {
  const result = run(directory);
  if (result.status !== 0) throw new Error(`devshell-source failed: ${result.err}`);
  return result.out;
};
const lines = (text: string) => text.split('\n').filter(line => line !== '');
// EVERY entry, so an extra directory or symlink is seen as well as an extra file.
const files = (path: string) => lines(sh(path, 'find . -mindepth 1 | LC_ALL=C sort').out);
const EXPECTED = [
  './flake.lock',
  './flake.nix',
  './nix',
  './nix/git-hooks',
  './nix/git-hooks/install.sh',
  './nix/shells.nix',
];

describe('scripts/local/devshell-source.sh', () => {
  test('the inputs are flake.nix, flake.lock and the files under nix/, whatever the index says', () => {
    const directory = checkout();
    const list = () => lines(run(directory, '--list').out).sort();
    expect(list()).toEqual(['flake.lock', 'flake.nix', 'nix/git-hooks/install.sh', 'nix/shells.nix']);
    writeFileSync(join(directory, 'nix/new.nix'), '{ }\n');
    expect(list()).toContain('nix/new.nix'); // untracked
    sh(directory, 'git add nix/new.nix');
    expect(list()).toContain('nix/new.nix'); // staged
    sh(directory, 'git rm -q --cached nix/shells.nix');
    expect(list()).toContain('nix/shells.nix'); // out of the index, still in the tree
    rmSync(join(directory, 'nix/new.nix'));
    sh(directory, 'git rm -q --cached -f nix/git-hooks/install.sh');
    rmSync(join(directory, 'nix/git-hooks/install.sh'));
    expect(list()).not.toContain('nix/git-hooks/install.sh');
  });

  test('--watch names the inputs, the directories holding them (a new or restored file is seen) and the script', () => {
    const watched = lines(run(checkout(), '--watch').out);
    for (const name of ['flake.nix', 'flake.lock', 'nix', 'nix/git-hooks', 'nix/shells.nix', owner]) {
      expect(watched).toContain(name);
    }
    expect(watched).not.toContain('README.md');
    // an EMPTY directory is watched too: a file created in it changes nothing else
    const directory = checkout();
    mkdirSync(join(directory, 'nix/empty'));
    expect(lines(run(directory, '--watch').out)).toContain('nix/empty');
    expect(new Set(watched).size).toBe(watched.length);
  });

  test('the folder is inside the worktree and holds exactly the inputs, byte for byte, exec bit kept', () => {
    const directory = checkout();
    const path = folder(directory);
    expect(path.startsWith(join(directory, '.direnv/devshell-src/'))).toBe(true);
    expect(files(path)).toEqual(EXPECTED);
    expect(readFileSync(join(path, 'nix/shells.nix'), 'utf8')).toBe('{ }\n');
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
  });

  test('a file that is not an input changes nothing; an edited input, a changed exec bit or a missing input names a new folder', () => {
    const directory = checkout();
    const first = folder(directory);
    writeFileSync(join(directory, 'README.md'), 'edited\n');
    expect(folder(directory)).toBe(first);

    const names = [first];
    const seen = (path: string) => {
      expect(names).not.toContain(path);
      names.push(path);
    };
    writeFileSync(join(directory, 'nix/shells.nix'), '{ } # comment\n');
    seen(folder(directory));
    writeFileSync(join(directory, 'flake.lock'), '{ "version": 7 }\n');
    seen(folder(directory));
    chmodSync(join(directory, 'nix/git-hooks/install.sh'), 0o644);
    seen(folder(directory));
    rmSync(join(directory, 'nix/shells.nix'));
    seen(folder(directory));
    writeFileSync(join(directory, 'nix/shells.nix'), '{ }\n');
    writeFileSync(join(directory, 'flake.lock'), '{}\n');
    chmodSync(join(directory, 'nix/git-hooks/install.sh'), 0o755);
    expect(folder(directory)).toBe(first);
  });

  test('the name hashes the RAW bytes, so a git line-ending filter cannot make two different files share one', () => {
    const filters = { '.gitattributes': 'nix/** text eol=lf\n' };
    const lf = folder(checkout(filters));
    const crlf = folder(checkout({ ...filters, 'nix/shells.nix': '{ }\r\n' }));
    expect(basename(crlf)).not.toBe(basename(lf));
    expect(readFileSync(join(crlf, 'nix/shells.nix'), 'utf8')).toBe('{ }\r\n');
  });

  test('two worktrees with the same inputs get the same name, each in its own folder', () => {
    const a = folder(checkout());
    const b = folder(checkout({ 'README.md': 'other\n', 'packages/b/index.ts': 'export {};\n' }));
    expect(basename(b)).toBe(basename(a));
    expect(b).not.toBe(a);
  });

  test('a folder that was edited, emptied or crowded is never used: the run takes its own correct copy', () => {
    const directory = checkout();
    const path = folder(directory);
    const damage = [
      () => writeFileSync(join(path, 'flake.nix'), 'tampered\n'),
      () => rmSync(join(path, 'nix/shells.nix')),
      () => writeFileSync(join(path, 'nix/extra.nix'), '{ }\n'),
      () => mkdirSync(join(path, 'nix/emptydir')),
      () => symlinkSync('flake.nix', join(path, 'nix/link.nix')),
      () => chmodSync(join(path, 'nix/git-hooks/install.sh'), 0o644),
    ];
    for (const hurt of damage) {
      writeFileSync(join(path, 'flake.nix'), FLAKE);
      rmSync(join(path, 'nix'), { recursive: true, force: true });
      cpSync(join(directory, 'nix'), join(path, 'nix'), { recursive: true });
      hurt();
      const used = folder(directory);
      expect(files(used)).toEqual(EXPECTED);
      expect(readFileSync(join(used, 'flake.nix'), 'utf8')).toBe(FLAKE);
      expect(sh(used, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
    }
  });

  test('eight runs at once in ONE worktree all succeed with a complete folder, and one folder carries the name', async () => {
    const directory = checkout();
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const child = Bun.spawn(['bash', owner], { cwd: directory });
        return { code: await child.exited, out: (await new Response(child.stdout).text()).trim() };
      }),
    );
    expect(results.map(result => result.code)).toEqual(Array(8).fill(0));
    for (const { out } of results) {
      expect(files(out)).toEqual(EXPECTED);
    }
    const named = readdirSync(join(directory, '.direnv/devshell-src')).filter(name => /^[0-9a-f]{40}$/.test(name));
    expect(named).toHaveLength(1);
    expect(results.some(result => basename(result.out) === named[0])).toBe(true);
  });

  test('a file name the list cannot carry, a symlink input, or a symlinked directory above one fails loudly', () => {
    expect(run(checkout({ 'nix/a b.nix': '{ }\n' })).err).toContain('unsupported input file name');

    const linked = checkout();
    rmSync(join(linked, 'nix/shells.nix'));
    symlinkSync('../flake.nix', join(linked, 'nix/shells.nix'));
    sh(linked, 'git add --all');
    expect(run(linked).err).toContain('symlink');

    const parent = checkout();
    mkdirSync(join(parent, 'elsewhere'));
    writeFileSync(join(parent, 'elsewhere/shells.nix'), '{ }\n');
    rmSync(join(parent, 'nix'), { recursive: true });
    symlinkSync('elsewhere', join(parent, 'nix'));
    expect(run(parent).status).toBe(1);
  });

  test('a checkout whose own path a flake URL cannot carry (a space, # or ?) fails loudly so .envrc falls back', () => {
    const parent = mkdtempSync(join(tmpdir(), 'My Projects '));
    scratch.push(parent);
    const spaced = join(parent, 'repo');
    cpSync(checkout(), spaced, { recursive: true });
    const result = run(spaced);
    expect(result.status).toBe(1);
    expect(result.err).toContain('cannot be written in a flake URL');
  });

  test('a restrictive umask changes neither the name nor the exec bit', () => {
    const directory = checkout();
    const path = folder(directory);
    const strict = sh(directory, `umask 077; bash ${owner}`);
    expect(strict.out).toBe(path);
    expect(sh(path, 'test -x nix/git-hooks/install.sh && echo x').out).toBe('x');
  });

  test('other names in the folder go once a day old; the current one and a fresh one stay', () => {
    const directory = checkout();
    const base = join(directory, '.direnv/devshell-src');
    mkdirSync(base, { recursive: true });
    const old = new Date(Date.now() - 3 * 86_400_000);
    for (const name of ['a'.repeat(40), '.new.crashed']) {
      mkdirSync(join(base, name));
      utimesSync(join(base, name), old, old);
    }
    mkdirSync(join(base, 'b'.repeat(40)));
    const path = folder(directory);
    expect(readdirSync(base).sort()).toEqual(['b'.repeat(40), basename(path)].sort());
  });
});

describe('.envrc', () => {
  /** Run the real .envrc in bash with direnv's functions stood in for; returns the calls it made in order. */
  function envrc(fakeScript: string): string[] {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    mkdirSync(join(directory, 'nix/sub'), { recursive: true });
    writeFileSync(join(directory, 'nix/sub/inner.nix'), '{ }\n');
    writeFileSync(join(directory, owner), fakeScript);
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    const shims =
      'watch_file() { echo "watch_file $*"; }; use() { echo "use $*"; }; log_error() { echo "log_error $*"; }';
    return lines(sh(directory, `${shims}\nsource ./.envrc`).out);
  }
  const working =
    '#!/usr/bin/env bash\nif [ "${1:-}" = --watch ]; then printf "flake.nix\\nnix\\n"; else echo /cache/abc; fi\n';

  test('watches what the owner names, then builds the shell from the folder it prints', () => {
    expect(envrc(working)).toEqual(['watch_file flake.nix nix', 'use flake path:/cache/abc']);
  });

  test('registers the watches BEFORE it takes the folder, so an edit in between re-runs the file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-order-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    writeFileSync(
      join(directory, owner),
      `#!/usr/bin/env bash\necho "script \${1:-take}" >> "${directory}/order"\necho flake.nix\n`,
    );
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    sh(directory, `watch_file() { echo watch >> "${directory}/order"; }; use() { :; }; source ./.envrc`);
    expect(lines(readFileSync(join(directory, 'order'), 'utf8'))).toEqual([
      'script --watch',
      'watch',
      'script take',
      'script --watch',
    ]);
  });

  test('a file that appears while the folder is taken sends it round again, so its watch is registered before the next copy', () => {
    const directory = mkdtempSync(join(tmpdir(), 'envrc-race-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    // The watch list gains nix/new.nix after the first folder is taken, and stays stable from then on.
    writeFileSync(
      join(directory, owner),
      `#!/usr/bin/env bash
if [ "\${1:-}" = --watch ]; then
  if [ -e "${directory}/taken" ]; then echo "flake.nix nix/new.nix"; else echo flake.nix; fi
else touch "${directory}/taken"; echo "/cache/\$(date +%s%N)"; fi
`,
    );
    chmodSync(join(directory, owner), 0o755);
    cpSync(join(repository, '.envrc'), join(directory, '.envrc'));
    const calls = lines(
      sh(
        directory,
        `watch_file() { echo "watch_file $*"; }; use() { echo "use $*"; }; log_error() { echo "log_error $*"; }; source ./.envrc`,
      ).out,
    );
    expect(calls.filter(call => call.startsWith('watch_file'))).toEqual([
      'watch_file flake.nix',
      'watch_file flake.nix nix/new.nix',
    ]);
    expect(calls.filter(call => call.startsWith('use flake path:'))).toHaveLength(1);
    expect(calls.at(-1)).toMatch(/^use flake path:\/cache\//);
  });

  test('falls back to plain use flake, and says so, when the script fails, still watching every nix file and directory', () => {
    const calls = envrc('#!/usr/bin/env bash\nexit 1\n');
    expect(calls[0]).toContain('log_error devshell-source.sh failed');
    expect(calls.slice(1, -1)).toEqual([
      'watch_file flake.nix flake.lock scripts/local/devshell-source.sh',
      'watch_file nix',
      'watch_file nix/sub',
      'watch_file nix/sub/inner.nix',
    ]);
    expect(calls.at(-1)).toBe('use flake');
  });

  test('falls back when only the folder step fails', () => {
    const calls = envrc('#!/usr/bin/env bash\nif [ "${1:-}" = --watch ]; then echo flake.nix; else exit 1; fi\n');
    expect(calls[0]).toBe('watch_file flake.nix');
    expect(calls.at(-1)).toBe('use flake');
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
  const readsOutside = (directory: string, expression: string) => {
    const shells = join(directory, 'nix/shells.nix');
    writeFileSync(
      shells,
      readFileSync(shells, 'utf8').replace('inherit shellHook;', `shellHook = shellHook + ${expression};`),
    );
    expect(sh(directory, 'git init -q . && git add --all').status).toBe(0);
    return Bun.spawnSync(['bash', join(directory, 'scripts/validate/devshell-inputs.sh')], { cwd: directory });
  };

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
      writeFileSync(join(directory, 'outside.txt'), 'not on the list\n');
      const result = readsOutside(directory, 'builtins.readFile ../outside.txt');
      expect(result.exitCode).toBe(1);
      const err = result.stderr.toString();
      expect(err).toContain('does not evaluate from the small folder');
      expect(err).toContain('outside.txt');
      expect(err).toContain('scripts/local/devshell-source.sh');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads an outside file only if it exists is red as a different derivation',
    () => {
      const directory = flakeCheckout();
      writeFileSync(join(directory, 'optional.txt'), 'present\n');
      const result = readsOutside(directory, '(if builtins.pathExists ../optional.txt then "# present" else "")');
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('different derivation');
    },
    EVALUATION_MS,
  );
});
