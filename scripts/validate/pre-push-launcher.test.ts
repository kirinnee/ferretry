import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The pre-push launcher (nix/git-hooks.nix) reads git's ref lines itself, because pre-commit hands its hooks only the FIRST ref.
// This runs the shell text of that launcher exactly as the nix file holds it, with a stand-in for pre-commit and for the guard.

const nixFile = readFileSync(join(import.meta.dir, '../../nix/git-hooks.nix'), 'utf8');
const block = (/prePushRefs = ''\n([\s\S]*?)\n {2}'';/u.exec(nixFile)?.[1] ?? '')
  .replaceAll("''${", '${')
  .replaceAll('${configPath}', '.pre-commit-config.yaml');

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const script = (path: string, body: string): void => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
};

interface Rig {
  readonly root: string;
  readonly repo: string;
  run: (stdin: string, args?: string[], env?: Record<string, string>) => { code: number; out: string };
  seen: (name: string) => string;
}

const rig = (options: { guard?: string } = {}): Rig => {
  const root = mkdtempSync(join(tmpdir(), 'prepush-launcher-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts/validate'), { recursive: true });
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  Bun.spawnSync(['git', 'init', '-q', repo], { env });
  script(join(root, 'pre-commit'), `printf '%s\\n' "$@" > "${root}/pc.args"; cat > "${root}/pc.stdin"`);
  if (options.guard !== undefined)
    script(
      join(repo, 'scripts/validate/no-home-content.sh'),
      `printf '%s\\n' "$@" > "${root}/guard.args"; cat > "${root}/guard.stdin"; ${options.guard}`,
    );
  script(
    join(root, 'launcher.sh'),
    `ferretry_hooks_dir=${root}/hooks\nferretry_pre_commit=${root}/pre-commit\n${block}`,
  );
  return {
    root,
    repo,
    run: (stdin, args = ['origin', 'git@example.invalid:x/y.git'], extra = {}) => {
      const done = Bun.spawnSync(['bash', join(root, 'launcher.sh'), ...args], {
        cwd: repo,
        env: { ...env, ...extra },
        stdin: new Blob([stdin]),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return { code: done.exitCode ?? -1, out: `${done.stdout.toString()}${done.stderr.toString()}` };
    },
    seen: name => {
      try {
        return readFileSync(join(root, name), 'utf8');
      } catch {
        return '(not run)';
      }
    },
  };
};

const REF1 =
  'refs/heads/a 1111111111111111111111111111111111111111 refs/heads/a 0000000000000000000000000000000000000000';
const REF2 =
  'refs/heads/b 2222222222222222222222222222222222222222 refs/heads/b 0000000000000000000000000000000000000000';

test('the block was found in the nix file', () => {
  expect(block).toContain('no-home-content.sh');
  expect(block).toContain('hook-impl');
});

test('one ref (the usual push): the guard is not started and pre-commit gets the line and the arguments, untouched', () => {
  const r = rig({ guard: 'exit 1' });
  const run = r.run(`${REF1}\n`);
  expect(run.code).toBe(0);
  expect(r.seen('guard.args')).toBe('(not run)');
  expect(r.seen('pc.stdin')).toBe(`${REF1}\n`);
  expect(r.seen('pc.args')).toContain('hook-impl');
  expect(r.seen('pc.args')).toContain('--hook-type=pre-push');
  expect(r.seen('pc.args')).toContain('git@example.invalid:x/y.git');
});

test('two refs: the guard judges all of them, then pre-commit still gets every line', () => {
  const r = rig({ guard: 'exit 0' });
  const run = r.run(`${REF1}\n${REF2}\n`);
  expect(run.code).toBe(0);
  expect(r.seen('guard.args')).toBe('--push\norigin\n');
  expect(r.seen('guard.stdin')).toBe(`${REF1}\n${REF2}\n`);
  expect(r.seen('pc.stdin')).toBe(`${REF1}\n${REF2}\n`);
});

test('two refs and a guard that refuses: the push is refused with its status and pre-commit is not run', () => {
  const r = rig({ guard: 'echo refused-by-guard; exit 1' });
  const run = r.run(`${REF1}\n${REF2}\n`);
  expect(run.code).toBe(1);
  expect(run.out).toContain('refused this push');
  expect(r.seen('pc.args')).toBe('(not run)');
});

test('a guard that does not finish in time refuses the push (status 124), it never lets it through', () => {
  const r = rig({ guard: 'exit 0' });
  const bin = join(r.root, 'bin');
  mkdirSync(bin);
  script(join(bin, 'timeout'), `printf '%s\\n' "$@" > "${r.root}/timeout.args"; exit 124`);
  const run = r.run(`${REF1}\n${REF2}\n`, undefined, { PATH: `${bin}:${process.env.PATH ?? ''}` });
  expect(run.code).toBe(124);
  expect(r.seen('timeout.args')).toContain('120');
  expect(r.seen('pc.args')).toBe('(not run)');
});

test('nothing pushed (no lines): pre-commit runs with an empty stdin and the guard is not started', () => {
  const r = rig({ guard: 'exit 1' });
  const run = r.run('');
  expect(run.code).toBe(0);
  expect(r.seen('guard.args')).toBe('(not run)');
  expect(r.seen('pc.stdin')).toBe('');
  expect(r.seen('pc.args')).toContain('hook-impl');
});

test('a revision without the guard script is skipped, not refused', () => {
  const r = rig();
  const run = r.run(`${REF1}\n${REF2}\n`);
  expect(run.code).toBe(0);
  expect(r.seen('pc.stdin')).toBe(`${REF1}\n${REF2}\n`);
});

test('REAL push of two branches, the second holding a copied line: refused through the real pre-commit and this launcher', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepush-real-'));
  roots.push(root);
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const bare = join(root, 'remote.git');
  const copied = 'a perfectly private sentence that only lives in my own instructions file';
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude/CLAUDE.md'), `${copied}\n`);
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    PRE_COMMIT_HOME: join(root, 'pc-home'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  const git = (...args: string[]): string => {
    const done = Bun.spawnSync(['git', ...args], { cwd: repo, env, stdout: 'pipe', stderr: 'pipe' });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`);
    return done.stdout.toString().trim();
  };
  Bun.spawnSync(['git', 'init', '-q', '--bare', bare], { env });
  mkdirSync(join(repo, 'scripts/validate'), { recursive: true });
  Bun.spawnSync(['git', 'init', '-q', '-b', 'main', repo], { env });
  for (const file of ['no-home-content.sh', 'no-home-content.ts'])
    writeFileSync(join(repo, 'scripts/validate', file), readFileSync(join(import.meta.dir, file)));
  chmodSync(join(repo, 'scripts/validate/no-home-content.sh'), 0o755);
  writeFileSync(
    join(repo, '.pre-commit-config.yaml'),
    [
      'repos:',
      '  - repo: local',
      '    hooks:',
      '      - id: home-content',
      '        name: home content',
      `        entry: ${process.execPath} ${join(repo, 'scripts/validate/no-home-content.ts')} --pre-push-env`,
      '        language: system',
      '        stages: [pre-push]',
      '        always_run: true',
      '        pass_filenames: false',
      '',
    ].join('\n'),
  );
  git('remote', 'add', 'origin', bare);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('push', '-q', 'origin', 'main');
  Bun.spawnSync(['pre-commit', 'install', '--hook-type', 'pre-push'], { cwd: repo, env });
  // the real launcher text of nix/git-hooks.nix replaces the hook pre-commit just wrote
  script(
    join(repo, '.git/hooks/pre-push'),
    `ferretry_hooks_dir=${join(repo, '.git/hooks')}\nferretry_pre_commit="$(command -v pre-commit)"\n${block}`,
  );
  git('switch', '-q', '-c', 'one');
  writeFileSync(join(repo, 'one.md'), 'an ordinary file with entirely harmless words in it\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  git('switch', '-q', '-c', 'two', 'main');
  writeFileSync(join(repo, 'two.md'), `${copied}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'two');
  const done = Bun.spawnSync(['git', 'push', 'origin', 'one:refs/heads/one', 'two:refs/heads/two'], {
    cwd: repo,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = `${done.stdout.toString()}${done.stderr.toString()}`;
  expect(done.exitCode).not.toBe(0);
  expect(out).toContain('two.md:1');
  expect(out).not.toContain(copied);
  expect(git('ls-remote', 'origin', 'refs/heads/two')).toBe('');
});
