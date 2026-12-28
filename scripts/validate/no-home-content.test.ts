import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { RuntimeFileSchema } from '../../packages/plugins/runtimes/contract/config.ts';
import { LoginFileSchema } from '../../packages/plugins/logins/contract/wire.ts';
import { dirname, join } from 'node:path';
import {
  forms,
  KEY_PATH,
  keyShaped,
  nameRegex,
  namesIn,
  parseAllowed,
  scanDiff,
  withoutBase,
} from './no-home-content.ts';

// The home folder here is MADE UP: nothing of anybody's real files is read, printed or kept. The guard runs as a child process with
// its own HOME, in throwaway git repositories, exactly the way a hook runs it.
const SCRIPT = join(import.meta.dir, 'no-home-content.ts');
const WRAPPER = join(import.meta.dir, 'no-home-content.sh');
const ZERO = '0'.repeat(40);
const COPIED = 'Never leave a half finished sentence in the shared instructions file';
const OTHER = 'A second made up sentence that only lives in the made up shell file';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const baseEnv = (home: string): Record<string, string> => ({
  PATH: process.env.PATH ?? '',
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
});

interface World {
  readonly home: string;
  readonly repo: string;
  readonly bare: string;
}

const world = (): World => {
  const root = mkdtempSync(join(tmpdir(), 'no-home-content-'));
  roots.push(root);
  const w = { home: join(root, 'home'), repo: join(root, 'repo'), bare: join(root, 'remote.git') };
  mkdirSync(w.home);
  mkdirSync(w.repo);
  Bun.spawnSync(['git', 'init', '-q', '--bare', w.bare], { env: baseEnv(w.home) });
  git(w, 'init', '-q', '-b', 'main');
  git(w, 'remote', 'add', 'origin', w.bare);
  return w;
};

const git = (w: World, ...args: string[]): string => {
  const done = Bun.spawnSync(['git', ...args], { cwd: w.repo, env: baseEnv(w.home), stdout: 'pipe', stderr: 'pipe' });
  if (done.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${done.stderr.toString()}`);
  return done.stdout.toString().trim();
};

const put = (path: string, text: string | Uint8Array): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const homeFile = (w: World, rel: string, text: string): void => put(join(w.home, rel), text);

const commit = (w: World, files: Record<string, string | Uint8Array>, message = 'work'): string => {
  for (const [rel, text] of Object.entries(files)) put(join(w.repo, rel), text);
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', message);
  return git(w, 'rev-parse', 'HEAD');
};

interface Run {
  readonly code: number;
  readonly out: string;
}

const guard = (
  w: World,
  args: string[],
  options: { stdin?: string; env?: Record<string, string>; file?: string } = {},
): Run => {
  const done = Bun.spawnSync([process.execPath, options.file ?? SCRIPT, ...args], {
    cwd: w.repo,
    env: { ...baseEnv(w.home), ...options.env },
    stdin: options.stdin === undefined ? 'ignore' : new Blob([options.stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: done.exitCode ?? -1, out: `${done.stdout.toString()}${done.stderr.toString()}` };
};

/** The ref lines git gives a pre-push hook. */
const refLine = (localRef: string, localSha: string, remoteRef: string, remoteSha = ZERO): string =>
  `${localRef} ${localSha} ${remoteRef} ${remoteSha}\n`;

const noLeak = (run: Run): void => {
  expect(run.out).not.toContain('half finished');
  expect(run.out).not.toContain('second made up');
};

test('a copied line in a staged test file is refused, naming the file, the line and the home file, never the line', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `# mine\n${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'src/a.test.ts'), `// header\n${COPIED}\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(1);
  expect(run.out).toContain('src/a.test.ts:2');
  expect(run.out).toContain('this line stands in your own ~/.claude/CLAUDE.md');
  noLeak(run);
  expect(readdirSync(w.home).filter(name => name !== '.bun')).toEqual(['.claude']); // nothing written beside the home files (bun keeps its own .bun)
});

test('a clean staged change, and a staged change of short lines, pass silently', () => {
  const w = world();
  homeFile(w, '.zshrc', 'export EDITOR=vim\nalias ll="ls -la"\n');
  commit(w, { 'README.md': 'hello\n' });
  put(
    join(w.repo, 'src/b.ts'),
    'export EDITOR=vim\nalias ll="ls -la"\nconst somethingElse = "entirely new text in this file";\n',
  );
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run).toEqual({ code: 0, out: '' });
});

test('a commit made with git commit-tree, then pushed to a bare repository, is refused by the pre-push ref lines', () => {
  const w = world();
  homeFile(w, '.codex/AGENTS.md', `${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  git(w, 'push', '-q', 'origin', 'main');
  const sneaky = Bun.spawnSync(['git', 'hash-object', '-w', '--stdin'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdin: new Blob([`${COPIED}\n`]),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  const tree = Bun.spawnSync(['git', 'mktree'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdin: new Blob([`100644 blob ${sneaky}\tnotes.txt\n`]),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  const sha = git(w, 'commit-tree', tree, '-p', base, '-m', 'made without hooks');
  const run = guard(w, ['--push', 'origin'], { stdin: refLine('refs/heads/tmp/x', sha, 'refs/heads/tmp/x') });
  expect(run.code).toBe(1);
  expect(run.out).toContain(`notes.txt:1 (${sha.slice(0, 10)})`);
  noLeak(run);
});

test('a real git push through a pre-push hook that runs the guard is refused and the bare repository gets nothing', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  git(w, 'push', '-q', 'origin', 'main');
  const hook = join(w.repo, '.git/hooks/pre-push');
  put(hook, `#!/usr/bin/env bash\nexec '${process.execPath}' '${SCRIPT}' --push "$1"\n`);
  chmodSync(hook, 0o755);
  commit(w, { 'notes.md': `${COPIED}\n` });
  const pushed = Bun.spawnSync(['git', 'push', 'origin', 'HEAD:refs/heads/tmp/leak'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(pushed.exitCode).not.toBe(0);
  expect(pushed.stderr.toString()).toContain('this line stands in your own ~/.claude/CLAUDE.md');
  expect(git({ ...w, repo: w.bare }, 'branch', '--list').includes('tmp/leak')).toBe(false);
});

test('a raw sha pushed to a branch name is judged, and so is the second of several refs', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  git(w, 'push', '-q', 'origin', 'main');
  git(w, 'checkout', '-q', '-b', 'side');
  const clean = commit(w, { 'c.md': 'a perfectly ordinary and original sentence about nothing\n' });
  git(w, 'checkout', '-q', '-b', 'dirty', base);
  const dirty = commit(w, { 'd.md': `${COPIED}\n` });
  const raw = guard(w, ['--push', 'origin'], { stdin: refLine(dirty, dirty, 'refs/heads/tmp/raw') });
  expect(raw.code).toBe(1);
  const many = guard(w, ['--push', 'origin'], {
    stdin:
      refLine('refs/heads/side', clean, 'refs/heads/side') + refLine('refs/heads/dirty', dirty, 'refs/heads/dirty'),
  });
  expect(many.code).toBe(1);
  expect(many.out).toContain('d.md:1');
  expect(many.out).not.toContain('c.md');
  const onlyClean = guard(w, ['--push', 'origin'], { stdin: refLine('refs/heads/side', clean, 'refs/heads/side') });
  expect(onlyClean).toEqual({ code: 0, out: '' });
  const deleted = guard(w, ['--push', 'origin'], { stdin: refLine('(delete)', ZERO, 'refs/heads/gone', dirty) });
  expect(deleted).toEqual({ code: 0, out: '' });
});

test('a line added in one commit and taken out in the next is still found over the range, but not in the end result', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  commit(w, { 'tmp.md': `${COPIED}\n` }, 'adds it');
  const tip = commit(w, { 'tmp.md': 'gone again\n' }, 'takes it out');
  const range = guard(w, ['--range', `${base}..${tip}`]);
  expect(range.code).toBe(1);
  expect(range.out).toContain('tmp.md:1');
  const endResult = guard(w, ['--tree', tip, '--base', base]);
  expect(endResult).toEqual({ code: 0, out: '' });
});

test('a new branch with no upstream is judged from what the remote does not have; already public commits are not', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n${OTHER}\n`);
  commit(w, { 'old.md': `${OTHER}\n` }, 'public long ago');
  git(w, 'push', '-q', 'origin', 'main');
  git(w, 'checkout', '-q', '-b', 'feature');
  const fresh = commit(w, { 'new.md': 'nothing special about this ordinary sentence here\n' });
  expect(guard(w, ['--unpushed', 'origin', fresh])).toEqual({ code: 0, out: '' });
  const bad = commit(w, { 'new2.md': `${COPIED}\n` });
  const run = guard(w, ['--unpushed', 'origin', bad]);
  expect(run.code).toBe(1);
  expect(run.out).toContain('new2.md:1');
  expect(run.out).not.toContain('old.md');
});

test('a line the repo already has at the base does not count, even indented, with CRLF or with a list marker (compared trimmed)', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const base = commit(w, { 'shipped/instructions.md': `    ${COPIED}   \r\nother\r\n` });
  git(w, 'push', '-q', 'origin', 'main');
  // its own branch moves the shipped text to another file and edits the original: both lines are the base's text
  const tip = commit(w, {
    'shipped/copy.md': `- ${COPIED}\n`,
    'shipped/instructions.md': `${COPIED}\nplus a new made up line of ordinary prose\n`,
  });
  expect(guard(w, ['--range', `${base}..${tip}`])).toEqual({ code: 0, out: '' });
  put(join(w.repo, 'again.md'), `\t${COPIED}\t\n`);
  git(w, 'add', '-A');
  expect(guard(w, ['--staged'])).toEqual({ code: 0, out: '' });
  // control: the same copy where the base has nothing is red
  const w2 = world();
  homeFile(w2, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w2, { 'README.md': 'hello\n' });
  put(join(w2.repo, 'again.md'), `\t${COPIED}\t\n`);
  git(w2, 'add', '-A');
  expect(guard(w2, ['--staged']).code).toBe(1);
});

test('FY_HOME_CONTENT_OK lets exactly that line through for that run and says so', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n${OTHER}\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'two.md'), `${COPIED}\n${OTHER}\n`);
  git(w, 'add', '-A');
  const id = git(w, 'write-tree').slice(0, 12);
  const one = guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: `${id}:two.md:1` } });
  expect(one.code).toBe(1); // the second line is still a copy
  expect(one.out).toContain(`allowed by FY_HOME_CONTENT_OK: ${id}:two.md:1`);
  expect(one.out).toContain('two.md:2');
  expect(one.out).toContain(`FY_HOME_CONTENT_OK=${id}:two.md:2`); // the refusal says exactly what to export
  const both = guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: `${id}:two.md:1,${id}:two.md:2,${id}:gone.md:9` } });
  expect(both.code).toBe(0);
  expect(both.out).toContain(`allowed by FY_HOME_CONTENT_OK: ${id}:two.md:2`);
  expect(both.out).toContain(`FY_HOME_CONTENT_OK entry ${id}:gone.md:9 matched no line`);
  noLeak(both);
  // an entry stays valid for its commit only: a later change of the stage is another tree, and the exported value lets nothing through
  put(join(w.repo, 'three.md'), 'a different and entirely harmless line of text\n');
  git(w, 'add', '-A');
  const later = guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: `${id}:two.md:1,${id}:two.md:2` } });
  expect(later.code).toBe(1);
  expect(later.out).not.toContain('allowed by');
  // the same for a commit: the entry names the commit it was given for
  const head = commit(w, {}, 'the copy, committed');
  const sha = git(w, 'rev-parse', 'HEAD');
  expect(sha).toBe(head);
  const base = git(w, 'rev-parse', 'HEAD~1');
  expect(
    guard(w, ['--range', `${base}..${sha}`], {
      env: { FY_HOME_CONTENT_OK: `${sha.slice(0, 12)}:two.md:1,${sha.slice(0, 12)}:two.md:2` },
    }).code,
  ).toBe(0);
  expect(
    guard(w, ['--range', `${base}..${sha}`], {
      env: { FY_HOME_CONTENT_OK: `${base.slice(0, 12)}:two.md:1,${base.slice(0, 12)}:two.md:2` },
    }).code,
  ).toBe(1);
});

test('a copy inside a patch (leading +), a quote, or with CRLF and indentation is found; a short line is not', () => {
  const w = world();
  homeFile(w, '.zshrc', `${COPIED}\nexport EDITOR=vim\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'fixture.patch'), `+${COPIED}\n`);
  put(join(w.repo, 'quote.md'), `> ${COPIED}\n`);
  put(join(w.repo, 'crlf.txt'), `\t  ${COPIED}  \r\nexport EDITOR=vim\r\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(1);
  for (const name of ['fixture.patch:1', 'quote.md:1', 'crlf.txt:1']) expect(run.out).toContain(name);
  expect(run.out).not.toContain('crlf.txt:2');
});

test('a home file that is a symlink is followed; a dangling one is not compared, and none readable at all refuses', () => {
  const w = world();
  const store = join(dirname(w.home), 'store');
  put(join(store, 'CLAUDE.md'), `${COPIED}\n`);
  mkdirSync(join(w.home, '.claude'), { recursive: true });
  symlinkSync(join(store, 'CLAUDE.md'), join(w.home, '.claude/CLAUDE.md'));
  symlinkSync(join(store, 'missing'), join(w.home, '.zshrc'));
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'x.md'), `${COPIED}\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(1);
  expect(run.out).toContain('not compared: ~/.zshrc (cannot be read)');
  expect(run.out).toContain('x.md:1');

  const w2 = world();
  symlinkSync(join(store, 'missing'), join(w2.home, '.zshrc'));
  commit(w2, { 'README.md': 'hello\n' });
  put(join(w2.repo, 'x.md'), `${COPIED}\n`);
  git(w2, 'add', '-A');
  const none = guard(w2, ['--staged']);
  expect(none.code).toBe(2);
  expect(none.out).toContain('none of your own files could be read');
});

test('a computer with none of these files passes silently, in every mode', () => {
  const w = world();
  const base = commit(w, { 'README.md': 'hello\n' });
  const tip = commit(w, { 'x.md': `${COPIED}\n` });
  put(join(w.repo, 'y.md'), `${COPIED}\n`);
  git(w, 'add', '-A');
  for (const args of [['--staged'], ['--range', `${base}..${tip}`], ['--unpushed', 'origin', tip], ['--tree', tip]])
    expect(guard(w, args)).toEqual({ code: 0, out: '' });
  expect(guard(w, ['--push', 'origin'], { stdin: refLine('refs/heads/x', tip, 'refs/heads/x') })).toEqual({
    code: 0,
    out: '',
  });
});

test('a home file over the size limit is not compared; a binary repo file is never scanned', () => {
  const w = world();
  homeFile(w, '.zshrc', `${COPIED}\n`);
  homeFile(w, '.bashrc', `${'#'.repeat(1000)}\n`.repeat(5000) + `${OTHER}\n`);
  commit(w, { 'README.md': 'hello\n' });
  const bytes = new Uint8Array([0, 1, 2, ...new TextEncoder().encode(`${COPIED}\n`), 0]);
  put(join(w.repo, 'blob.bin'), bytes);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(0);
  expect(run.out).toContain('not compared: ~/.bashrc (too large)');
  expect(run.out).toContain('not compared: blob.bin (binary)');
  expect(run.out).toContain('not compared: a picture or other binary file is not read');
});

test('a merge counts only lines no parent has; a line a conflict resolution writes anew is counted', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n${OTHER}\n`);
  commit(w, { 'a.md': 'first\n' });
  git(w, 'push', '-q', 'origin', 'main');
  git(w, 'checkout', '-q', '-b', 'side');
  const sideTip = commit(w, { 'side.md': `${COPIED}\n` }, 'side adds the copy');
  git(w, 'push', '-q', 'origin', 'side'); // already public: the copy is not this merge's
  git(w, 'checkout', '-q', 'main');
  commit(w, { 'main.md': 'ordinary new text on the main branch only\n' });
  git(w, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  expect(guard(w, ['--unpushed', 'origin', 'HEAD'])).toEqual({ code: 0, out: '' });
  expect(sideTip).not.toBe('');

  git(w, 'checkout', '-q', '-b', 'one');
  commit(w, { 'c.md': 'one\n' });
  git(w, 'checkout', '-q', 'main');
  git(w, 'checkout', '-q', '-b', 'two');
  commit(w, { 'c.md': 'two\n' });
  const merge = Bun.spawnSync(['git', 'merge', '--no-commit', 'one'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(merge.exitCode).toBe(1); // a conflict on c.md
  put(join(w.repo, 'c.md'), `${OTHER}\n`);
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', 'resolve by writing a new line');
  const run = guard(w, ['--unpushed', 'origin', 'HEAD']);
  expect(run.code).toBe(1);
  expect(run.out).toContain('c.md:1');
  expect(run.out).not.toContain('side.md');
});

test('fifty changed files are all read, and the one copy among them is found', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  for (let index = 0; index < 50; index += 1)
    put(
      join(w.repo, `src/f${index}.ts`),
      Array.from({ length: 200 }, (_, line) => `export const value${index}x${line} = ${line};`).join('\n'),
    );
  git(w, 'add', '-A');
  put(join(w.repo, 'src/f49.ts'), `${COPIED}\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(1);
  expect(run.out).toContain('src/f49.ts:1');
});

test('the .sh wrapper runs the same checker, and a bad call prints the usage and exits 2', () => {
  const w = world();
  commit(w, { 'README.md': 'hello\n' });
  const done = Bun.spawnSync(['bash', WRAPPER, '--nope'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(done.exitCode).toBe(2);
  expect(done.stderr.toString()).toContain('usage: no-home-content.sh');
  expect(existsSync(WRAPPER)).toBe(true);
});

test('pure parts: forms, scanDiff, withoutBase and parseAllowed', () => {
  expect(forms('short')).toEqual([]);
  expect(forms(`  - ${COPIED}  \r`)).toEqual([`- ${COPIED}`, COPIED]);
  const diff = [
    'commit abc',
    'diff --git a/x.md b/x.md',
    '--- a/x.md',
    '+++ b/x.md',
    '@@ -0,0 +1,2 @@',
    `+${COPIED}`,
    '+++ not a header, a line that starts with two plus signs',
    'diff --cc y.md',
    '--- a/y.md',
    '--- b/y.md',
    '+++ b/y.md',
    '@@@ -1,1 -1,1 +1,2 @@@',
    ` +${COPIED}`,
    `++${OTHER}`,
  ];
  const home = new Map([
    [COPIED, '~/a'],
    [OTHER, '~/b'],
  ]);
  const found = scanDiff(diff, home);
  expect(found.hits.map(hit => `${hit.path}:${hit.line}`)).toEqual(['x.md:1', 'y.md:2']);
  expect(withoutBase(found.hits, [`   ${COPIED}`])).toHaveLength(1);
  expect(
    parseAllowed(
      'abcdef1:a/b.ts:3, c.md:5 abcdef12:c.md:x deadbee:d.md:0 12345:e:7 ABCDEF12:f:1 0123456789abcdef:dir/f.md:7:9',
    ),
  ).toEqual([
    { id: 'abcdef1', path: 'a/b.ts', line: 3 },
    { id: '0123456789abcdef', path: 'dir/f.md:7', line: 9 },
  ]);
});

test('the pre-commit pre-push hook mode reads the ref pair pre-commit hands it, and a delete or an empty push passes', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  git(w, 'push', '-q', 'origin', 'main');
  const dirty = commit(w, { 'd.md': `${COPIED}\n` });
  const env = (to: string, from: string): Record<string, string> => ({
    PRE_COMMIT_TO_REF: to,
    PRE_COMMIT_FROM_REF: from,
    PRE_COMMIT_REMOTE_NAME: 'origin',
  });
  const run = guard(w, ['--pre-push-env'], { env: env(dirty, base) });
  expect(run.code).toBe(1);
  expect(run.out).toContain('d.md:1');
  expect(guard(w, ['--pre-push-env'], { env: env(dirty, dirty) })).toEqual({ code: 0, out: '' });
  expect(guard(w, ['--pre-push-env'], { env: env(ZERO, base) })).toEqual({ code: 0, out: '' });
  expect(guard(w, ['--pre-push-env']).code).toBe(2); // nothing to tell what is pushed: it cannot judge
});

test('a repo file with a line over the limit is said, not passed in silence', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'long.txt'), `${'x'.repeat(25_000)}\nan ordinary short line of harmless text here\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(0);
  expect(run.out).toContain('not compared: long.txt (a line over 20000 characters)');
});

test('a commit message line, a tag message line and the name of a pushed ref are judged, and never printed', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  git(w, 'push', '-q', 'origin', 'main');
  const clean = commit(
    w,
    { 'a.md': 'an ordinary file with entirely harmless words in it\n' },
    'a short and harmless subject',
  );
  expect(guard(w, ['--unpushed', 'origin', clean])).toEqual({ code: 0, out: '' });
  const said = commit(w, { 'b.md': 'another ordinary file with entirely harmless words\n' }, `subject\n\n${COPIED}\n`);
  const run = guard(w, ['--unpushed', 'origin', said]);
  expect(run.code).toBe(1);
  expect(run.out).toContain(`commit-message:3 (${said.slice(0, 10)})`);
  noLeak(run);
  expect(guard(w, ['--range', `${base}..${clean}`])).toEqual({ code: 0, out: '' });
  // a tag message
  git(w, 'tag', '-a', '-m', `release\n\n${COPIED}`, 'v-test', clean);
  const tagSha = git(w, 'rev-parse', 'v-test');
  const tag = guard(w, ['--push', 'origin'], { stdin: refLine('refs/tags/v-test', tagSha, 'refs/tags/v-test') });
  expect(tag.code).toBe(1);
  expect(tag.out).toContain('tag-message:3');
  noLeak(tag);
  // the name of a pushed ref
  const named = guard(w, ['--push', 'origin'], {
    stdin: refLine(
      'refs/heads/x',
      clean,
      'refs/heads/fix/never-leave-a-half-finished-sentence-in-the-shared-instructions-file',
    ),
  });
  expect(named.code).toBe(1);
  expect(named.out).toContain('ref-name 1');
  expect(named.out).not.toContain('half-finished');
  expect(
    guard(w, ['--push', 'origin'], { stdin: refLine('refs/heads/x', clean, 'refs/heads/fix/home-content-guard') }).code,
  ).toBe(0);
});

test('a commit message file is judged (comment lines are not), as the commit-msg hook and server-commit.sh give it', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  const file = join(dirname(w.repo), 'MSG');
  put(file, `fix: something small\n\n# ${COPIED}\n`);
  expect(guard(w, ['--message-file', file])).toEqual({ code: 0, out: '' });
  put(file, `fix: something small\n\n${COPIED}\n`);
  const run = guard(w, ['--message-file', file]);
  expect(run.code).toBe(1);
  expect(run.out).toContain('commit-message:3');
  noLeak(run);
  const missing = guard(w, ['--message-file', join(dirname(w.repo), 'NO-SUCH-FILE')]);
  expect(missing.code).toBe(2);
  expect(missing.out).toContain('the message file cannot be read');
  expect(missing.out).not.toContain('NO-SUCH-FILE');
});

// ---- a REAL `git push` through the real pre-commit (what a hook sees in life, not our own --push mode) ----

const realPush = (w: World): void => {
  put(
    join(w.repo, '.pre-commit-config.yaml'),
    [
      'repos:',
      '  - repo: local',
      '    hooks:',
      '      - id: home-content',
      '        name: home content',
      `        entry: ${process.execPath} ${SCRIPT} --pre-push-env`,
      '        language: system',
      '        stages: [pre-push]',
      '        verbose: true',
      '        always_run: true',
      '        pass_filenames: false',
      '',
    ].join('\n'),
  );
  const env = { ...baseEnv(w.home), PRE_COMMIT_HOME: join(dirname(w.repo), 'pre-commit-home') };
  const done = Bun.spawnSync(['pre-commit', 'install', '--hook-type', 'pre-push'], { cwd: w.repo, env });
  if (done.exitCode !== 0) throw new Error(`pre-commit install failed: ${done.stderr.toString()}`);
};

const push = (w: World, ...args: string[]): Run => {
  const env = { ...baseEnv(w.home), PRE_COMMIT_HOME: join(dirname(w.repo), 'pre-commit-home') };
  const done = Bun.spawnSync(['git', 'push', ...args], { cwd: w.repo, env, stdout: 'pipe', stderr: 'pipe' });
  return { code: done.exitCode ?? -1, out: `${done.stdout.toString()}${done.stderr.toString()}` };
};

const remoteRefs = (w: World): string =>
  Bun.spawnSync(['git', 'for-each-ref', '--format=%(refname)'], {
    cwd: w.bare,
    env: baseEnv(w.home),
    stdout: 'pipe',
  }).stdout.toString();

/** A repository with the real pre-push hook installed, one public commit on origin, and a home that holds COPIED. */
const hooked = (): { w: World; base: string } => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n# ${COPIED}\n`);
  const base = commit(w, { 'README.md': 'hello\n' });
  realPush(w);
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', 'the hook config');
  expect(push(w, '-q', 'origin', 'main').code).toBe(0);
  return { w, base };
};

const parentless = (w: World, text: string): string => {
  const blob = Bun.spawnSync(['git', 'hash-object', '-w', '--stdin'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdin: new Blob([text]),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  const tree = Bun.spawnSync(['git', 'mktree'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdin: new Blob([`100644 blob ${blob}\tnotes.txt\n`]),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  return git(w, 'commit-tree', tree, '-m', 'parentless');
};

test('REAL push: a commit without a parent, and a push by address, are judged (the hook sees no TO_REF there)', () => {
  const { w } = hooked();
  const orphan = parentless(w, `${COPIED}\n`);
  const refused = push(w, 'origin', `${orphan}:refs/heads/tmp/orphan`);
  expect(refused.code).not.toBe(0);
  expect(refused.out).toContain('this line stands in your own ~/.claude/CLAUDE.md');
  expect(remoteRefs(w)).not.toContain('tmp/orphan');
  noLeak(refused);
  // by address: a copied line in a new commit is refused, and an old public line elsewhere in the history is not judged again
  commit(w, { 'dirty.md': `${COPIED}\n` });
  const byAddress = push(w, w.bare, 'HEAD:refs/heads/tmp/addr');
  expect(byAddress.code).not.toBe(0);
  expect(byAddress.out).toContain('dirty.md:1');
  git(w, 'reset', '-q', '--hard', 'HEAD~1');
  commit(w, { 'fine.md': 'a perfectly ordinary and original sentence about nothing\n' });
  const ok = push(w, w.bare, 'HEAD:refs/heads/tmp/addr-ok');
  expect(ok.code).toBe(0);
  expect(ok.out).toContain('Passed');
});

test('REAL push: the message of a pushed tag and a message line that starts with # are judged', () => {
  const { w } = hooked();
  const clean = commit(
    w,
    { 'a.md': 'an ordinary file with entirely harmless words in it\n' },
    'a short and harmless subject',
  );
  git(w, 'tag', '-a', '--cleanup=verbatim', '-m', `release\n\n${COPIED}`, 'v1', clean);
  const tag = push(w, 'origin', 'v1');
  expect(tag.code).not.toBe(0);
  expect(tag.out).toContain('tag-message:3');
  expect(remoteRefs(w)).not.toContain('refs/tags/v1');
  noLeak(tag);
  git(w, 'tag', '-a', '--cleanup=verbatim', '-m', `release\n\n# ${COPIED}`, 'v2', clean);
  expect(push(w, 'origin', 'v2').code).not.toBe(0);
  git(w, 'tag', '-d', 'v1', 'v2');
  const hashed = commit(
    w,
    { 'b.md': 'another ordinary file with entirely harmless words\n' },
    `subject\n\n# ${COPIED}`,
  );
  const refused = push(w, 'origin', `${hashed}:refs/heads/tmp/hash`);
  expect(refused.code).not.toBe(0);
  expect(refused.out).toContain('commit-message:3');
  noLeak(refused);
});

test('the hook mode: a tip from the local ref when TO_REF is unset, a delete is only a zero sha, and nothing to tell what is pushed is exit 2', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  const dirty = commit(w, { 'd.md': `${COPIED}\n` });
  const run = guard(w, ['--pre-push-env'], { env: { PRE_COMMIT_LOCAL_BRANCH: dirty, PRE_COMMIT_REMOTE_NAME: w.bare } });
  expect(run.code).toBe(1);
  expect(run.out).toContain('d.md:1');
  expect(guard(w, ['--pre-push-env'], { env: { PRE_COMMIT_TO_REF: ZERO } })).toEqual({ code: 0, out: '' });
  expect(guard(w, ['--pre-push-env']).code).toBe(2);
});

test('a home folder that cannot be read is said; a ref to a plain file object is exit 2; a message file stops at the scissors line', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  const target = join(dirname(w.repo), 'a-plain-file');
  put(target, 'x\n');
  symlinkSync(target, join(w.home, '.claude/hooks')); // a "folder" that is not one: reading it fails with ENOTDIR
  const base = commit(w, { 'README.md': 'hello\n' });
  const blob = Bun.spawnSync(['git', 'hash-object', '-w', '--stdin'], {
    cwd: w.repo,
    env: baseEnv(w.home),
    stdin: new Blob(['x\n']),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  const plain = guard(w, ['--push', 'origin'], { stdin: refLine('refs/heads/x', blob, 'refs/heads/x') });
  expect(plain.code).toBe(2);
  expect(plain.out).toContain('which cannot be judged');
  const run = guard(w, ['--staged']);
  expect(run.out).toContain('not compared: ~/.claude/hooks (cannot be read)');
  expect(base).not.toBe('');
  const file = join(dirname(w.repo), 'MSG2');
  put(file, `fix: something small\n\n# ------------------------ >8 ------------------------\n${COPIED}\n`);
  expect(guard(w, ['--message-file', file]).code).toBe(0);
  put(file, `${COPIED}\n\n# ------------------------ >8 ------------------------\n`);
  expect(guard(w, ['--message-file', file]).code).toBe(1);
});

test('REAL push: a tag that points at a tag has every message on the chain judged', () => {
  const { w } = hooked();
  const clean = commit(
    w,
    { 'a.md': 'an ordinary file with entirely harmless words in it\n' },
    'a short and harmless subject',
  );
  git(w, 'tag', '-a', '--cleanup=verbatim', '-m', `inner\n\n${COPIED}`, 'inner', clean);
  git(w, 'tag', '-a', '-m', 'outer says only harmless words', 'outer', 'inner');
  const run = push(w, 'origin', 'outer');
  expect(run.code).not.toBe(0);
  expect(run.out).toContain('tag-message:3');
  expect(remoteRefs(w)).not.toContain('refs/tags/outer');
  noLeak(run);
});

test('the names of logins and runtimes warn (never red) and are never printed; ordinary words, short names, longer words and credential files do not', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/logins/zebrafish.yaml', 'name: zebrafish-main\nnote: a line that is not read\n');
  homeFile(w, '.ferretry5/config/runtimes/orchid-rt.yaml', 'model: x\n');
  homeFile(w, '.ferretry/config/logins/mm.yaml', 'name: mm\n');
  homeFile(w, '.ferretry/config/logins/sunflower-token.yaml', 'name: sunflowerkey\n');
  homeFile(w, '.ferretry/config/runtimes/claude.yaml', 'name: claude\n');
  commit(w, { 'README.md': 'we write about claude here, and about nothing else of note\n' });
  put(
    join(w.repo, 'tests/fixture.ts'),
    [
      'login: zebrafish-main',
      'runtime = "orchid-rt";',
      'zebrafishing is a longer word',
      'mm and sunflowerkey and claude',
      '',
    ].join('\n'),
  );
  put(join(w.repo, 'scenes/orchid-rt.json'), '{}\n');
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.code).toBe(0); // a warning, never red
  expect(run.out).toContain('tests/fixture.ts:1');
  expect(run.out).toContain('tests/fixture.ts:2');
  expect(run.out).not.toContain('tests/fixture.ts:3');
  expect(run.out).not.toContain('tests/fixture.ts:4');
  expect(run.out).toContain('a file name');
  expect(run.out).toContain('holds the name of one of your logins or runtimes: is it a made-up one?');
  for (const secret of ['zebrafish', 'sunflower']) expect(run.out).not.toContain(secret);
  expect(run.out).not.toContain('orchid-rt.json');
  // a message holds one too
  const said = commit(
    w,
    { 'b.md': 'another ordinary file with entirely harmless words\n' },
    'subject\n\nthe login zebrafish-main again',
  );
  const message = guard(w, ['--unpushed', 'origin', said]);
  expect(message.code).toBe(0);
  expect(message.out).toContain(`commit-message:3 (${said.slice(0, 10)}) holds the name`);
  expect(message.out).not.toContain('zebrafish');
});

test('a name that stands in the base tree is an ordinary word and does not warn; no names and no home files stays silent', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/runtimes/orchid-rt.yaml', 'model: x\n');
  commit(w, { 'docs.md': 'the orchid-rt runtime is described here for everyone\n' });
  put(join(w.repo, 'new.md'), 'a new line that mentions orchid-rt again\n');
  git(w, 'add', '-A');
  expect(guard(w, ['--staged'])).toEqual({ code: 0, out: '' });
  const bare = world();
  commit(bare, { 'a.md': 'hello\n' });
  put(join(bare.repo, 'b.md'), 'a new line that mentions orchid-rt again\n');
  git(bare, 'add', '-A');
  expect(guard(bare, ['--staged'])).toEqual({ code: 0, out: '' });
});

// ---- the names piece through a REAL git push ----

const namesWorld = (): World => {
  const w = world();
  homeFile(w, '.ferretry5/config/logins/zebrafish.yaml', 'name: zebrafish-main\n');
  homeFile(w, '.ferretry5/config/logins/blue-heron.yaml', 'name: Blue Heron # the second login\n');
  homeFile(w, '.ferretry/config/runtimes/claude.yaml', 'name: claude\n');
  commit(w, { 'README.md': 'we write about claude here, and about nothing else of note\n' });
  realPush(w);
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', 'the hook config');
  expect(push(w, '-q', 'origin', 'main').code).toBe(0);
  return w;
};

test('REAL push: a file named after a login says "a file whose name holds one", never the name, in every line of the output', () => {
  const w = namesWorld();
  commit(w, { 'scenes/zebrafish-main.json': '{"login": "zebrafish-main"}\n' }, 'add a scene');
  const run = push(w, 'origin', 'HEAD:refs/heads/tmp/scene');
  expect(run.code).toBe(0); // a warning, never red
  expect(run.out).toContain('a file whose name holds one of your logins or runtimes:1');
  expect(run.out.toLowerCase()).not.toContain('zebrafish');
  // a picture cannot be read: it is said, and still without the name (in a world where no path with the name is public yet)
  const other = namesWorld();
  commit(
    other,
    { 'scenes/zebrafish-main.png': new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3, 0, 0, 255, 0]) },
    'add a picture',
  );
  const second = push(other, 'origin', 'HEAD:refs/heads/tmp/scene2');
  expect(second.out).toContain('not compared: a file whose name holds one of your logins or runtimes (binary)');
  expect(second.out.toLowerCase()).not.toContain('zebrafish');
});

test('REAL push: every name on a line counts, not only the first (a name that is in the base is dropped alone)', () => {
  const w = namesWorld();
  commit(w, { 'tests/scene.ts': 'const line = "runtime claude on login zebrafish-main";\n' }, 'add a test');
  const run = push(w, 'origin', 'HEAD:refs/heads/tmp/names');
  expect(run.code).toBe(0);
  expect(run.out).toContain('tests/scene.ts:1');
  expect(run.out.toLowerCase()).not.toContain('zebrafish');
  // one line, two names: one warning for the line, not two
  commit(w, { 'tests/scene2.ts': 'const line = "zebrafish-main and blue heron";\n' }, 'add another test');
  const two = push(w, 'origin', 'HEAD:refs/heads/tmp/names2');
  expect(two.out.match(/tests\/scene2\.ts:1/gu)?.length).toBe(1);
});

test('a name with spaces is looked for as a whole, with a comment after it dropped', () => {
  const w = namesWorld();
  put(join(w.repo, 'docs/note.md'), 'the Blue Heron login is mine\nthe blue sky and the heron\n');
  git(w, 'add', '-A');
  const run = guard(w, ['--staged']);
  expect(run.out).toContain('docs/note.md:1');
  expect(run.out).not.toContain('docs/note.md:2');
  expect(run.out.toLowerCase()).not.toContain('heron');
});

test('the pure part: namesIn gives every different name once, a name with spaces as a whole', () => {
  const re = nameRegex(['claude', 'blue heron', 'zebrafish']);
  expect(re).toBeDefined();
  if (re === undefined) return;
  expect(namesIn('runtime claude on login zebrafish and Claude again', re).sort()).toEqual(['claude', 'zebrafish']);
  expect(namesIn('the Blue   Heron login', re)).toEqual(['blue heron']);
  expect(namesIn('a blue sky and a heron', re)).toEqual([]);
});

test('key-shaped text in a scene, fixture, test or doc warns (place only, never the text); pretend keys, hashes, other paths and base lines do not', () => {
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  // the shapes are built here, so this file holds none of them in one piece
  const sk = `${'sk'}-${'proj'}-Ab12Cd34Ef56Gh78Ij90`;
  const gh = `${'ghp'}_abcdefghijklmnopqrstuvwxyz0123456789`;
  const aws = `${'AKIA'}ABCDEFGH12345678`;
  const jwt = `${'eyJ'}hbGciOiJIUzI1NiJ9.${'eyJ'}zdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop012345`;
  const run = `${'q8Zr3Kd9Lm2Xv7Bn5'}${'Tc1Wy4Hs6Jf0Pg8Ae3Uo'}`;
  commit(w, { 'tests/old.json': `{"k": "${run}"}\n` });
  put(
    join(w.repo, 'tests/data.json'),
    [
      `"a": "${sk}"`,
      `"b": "${gh}"`,
      `"c": "${aws}"`,
      `"d": "${jwt}"`,
      `"e": "${run}x"`,
      '"f": "sk-example-not-a-key"',
      `"g": "${sk} fake"`,
      `"h": "${'a1b2c3d4e5'.repeat(4)}"`,
      '"i": "a_long_camel_case_identifier_name_here_without_digits"',
      `{"k": "${run}"}`,
      '',
    ].join('\n'),
  );
  put(join(w.repo, 'src/app.ts'), `const k = "${sk}";\n`);
  put(join(w.repo, 'docs/guide.md'), `token ${gh}\n`);
  git(w, 'add', '-A');
  const found = guard(w, ['--staged']);
  expect(found.code).toBe(0); // a warning, never red
  for (const place of [
    'tests/data.json:1 holds',
    'tests/data.json:2 holds',
    'tests/data.json:3 holds',
    'tests/data.json:4 holds',
    'tests/data.json:5 holds',
    'tests/data.json:7 holds', // the mark must be in the key itself, not elsewhere on the line
    'docs/guide.md:1 holds',
  ])
    expect(found.out).toContain(place);
  for (const place of [
    'tests/data.json:6 holds',
    'tests/data.json:8 holds',
    'tests/data.json:9 holds',
    'tests/data.json:10 holds',
    'src/app.ts',
  ])
    expect(found.out).not.toContain(place);
  expect(found.out).toContain('holds text shaped like a key or token and does not say example, fake or not-a-key');
  for (const text of ['proj-', 'ghp', 'AKIA', 'q8Zr3', 'eyJ']) expect(found.out).not.toContain(text);
});

test('pure parts: keyShaped says yes only for key shapes and long random runs that do not say they are pretend', () => {
  expect(keyShaped(`${'sk'}-${'ant'}-api03-abcdefghijklmnop`)).toBe(true);
  expect(keyShaped('sk-example-not-a-key')).toBe(false);
  expect(keyShaped('task-abcdefghijklmnopqrstuvwxyz')).toBe(false);
  expect(keyShaped('0123456789abcdef0123456789abcdef0123')).toBe(false);
  expect(keyShaped('short line')).toBe(false);
  expect(KEY_PATH.test('packages/x/tests/unit/a.ts')).toBe(true);
  expect(KEY_PATH.test('docs/a.md')).toBe(true);
  expect(KEY_PATH.test('packages/x/src/a.ts')).toBe(false);
});

// ---- the shape of the files comes from OUR OWN schema, never from a guess: a login and a runtime hold `label:` ----

/** A login file as the app writes it: built, checked and written through the schema the daemon reads it with. */
const loginFile = (label: string): string =>
  Bun.YAML.stringify(JSON.parse(JSON.stringify(LoginFileSchema.parse({ harness: 'claude-code', label }))), null, 2);
const runtimeFile = (label: string): string =>
  Bun.YAML.stringify(
    JSON.parse(JSON.stringify(RuntimeFileSchema.parse({ login: 'main', profile: 'default', label }))),
    null,
    2,
  );

test('the label of a real login or runtime file is looked for, with @, + and a middle dot in it, in a REAL push', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/logins/lg1.yaml', loginFile('Zebrafish Main'));
  homeFile(w, '.ferretry5/config/logins/lg2.yaml', loginFile('ChatGPT · Heron Home'));
  homeFile(w, '.ferretry5/config/logins/lg3.yaml', loginFile('kirin.work+codex@example.invalid'));
  homeFile(w, '.ferretry5/config/runtimes/rt1.yaml', runtimeFile('Quick Otter Run'));
  commit(w, { 'README.md': 'we write about claude here, and about nothing else of note\n' });
  realPush(w);
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', 'the hook config');
  expect(push(w, '-q', 'origin', 'main').code).toBe(0);
  commit(
    w,
    {
      'tests/labels.ts': [
        'const a = "the login Zebrafish Main";',
        'const b = "the login ChatGPT · Heron Home";',
        'const c = "mail kirin.work+codex@example.invalid please";',
        'const d = "runtime Quick Otter Run";',
        'const e = "a login called Zebra only";',
        '',
      ].join('\n'),
    },
    'add labels',
  );
  const run = push(w, 'origin', 'HEAD:refs/heads/tmp/labels');
  expect(run.code).toBe(0);
  for (const place of ['tests/labels.ts:1', 'tests/labels.ts:2', 'tests/labels.ts:3', 'tests/labels.ts:4'])
    expect(run.out).toContain(place);
  expect(run.out).not.toContain('tests/labels.ts:5');
  for (const word of ['zebrafish', 'otter', 'heron', 'kirin']) expect(run.out.toLowerCase()).not.toContain(word);
});

test('a name never prints through the person\'s own file, and not in the "matched no line" answer either', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/logins/lg1.yaml', loginFile('Zebrafish Main'));
  homeFile(w, '.claude/hooks/zebrafish main.sh', `${COPIED}\n`);
  put(join(w.home, '.claude/hooks/zebrafish main.bin'), new Uint8Array([0, 1, 2, 3, 0]));
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'notes.md'), `${COPIED}\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: 'abcdef1:scenes/zebrafish-main.json:3' } });
  expect(run.code).toBe(1);
  expect(run.out).toContain('notes.md:1');
  expect(run.out).toContain('matched no line');
  expect(run.out.toLowerCase()).not.toContain('zebrafish');
});

test('only a name that does NOT stand in the base is hidden: a red line under a path with an ordinary name is found and its escape works', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/runtimes/claude.yaml', runtimeFile('Claude'));
  homeFile(w, '.ferretry5/config/logins/lg1.yaml', loginFile('Zebrafish Main'));
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'packages/plugins/claude-code/base.ts': 'export const base = 1;\n' });
  put(join(w.repo, 'packages/plugins/claude-code/leak.md'), `${COPIED}\n`);
  git(w, 'add', '-A');
  const red = guard(w, ['--staged']);
  expect(red.code).toBe(1);
  expect(red.out).toContain('packages/plugins/claude-code/leak.md:1');
  const printed = /FY_HOME_CONTENT_OK=(\S+)/u.exec(red.out)?.[1] ?? '';
  expect(printed).not.toBe('');
  expect(guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: printed } }).code).toBe(0);
  // a path whose name is NOT in the base is hidden, named by a number, and that escape works too
  git(w, 'reset', '-q');
  put(join(w.repo, 'scenes/zebrafish-main.json'), `${COPIED}\n`);
  git(w, 'add', 'scenes/zebrafish-main.json');
  const hidden = guard(w, ['--staged']);
  expect(hidden.code).toBe(1);
  expect(hidden.out.toLowerCase()).not.toContain('zebrafish');
  expect(hidden.out).toContain('a file whose name holds one of your logins or runtimes #1:1');
  const token = /FY_HOME_CONTENT_OK=(\S+)/u.exec(hidden.out)?.[1] ?? '';
  expect(token).toContain(':#1:1');
  expect(guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: token } }).code).toBe(0);
});

test('key text: the sentence says what to do with a real key; "example" elsewhere on the line does not silence a real shape', () => {
  const sk = `${'sk'}-${'proj'}-Ab12Cd34Ef56Gh78Ij90`;
  expect(keyShaped(`curl https://api.example.com -H "x-api-key: ${sk}"`)).toBe(true);
  expect(keyShaped(`${'sk'}-example-not-a-key`)).toBe(false);
  const w = world();
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'tests/k.ts'), `const k = "${sk}";\n`);
  git(w, 'add', '-A');
  expect(guard(w, ['--staged']).out).toContain('if it is real, stop: do not push, replace the key');
});

test('an exemption whose path holds a name that is nowhere else in the change never prints the name', () => {
  const w = world();
  homeFile(w, '.ferretry5/config/logins/lg1.yaml', loginFile('Zebrafish Main'));
  homeFile(w, '.claude/CLAUDE.md', `${COPIED}\n`);
  commit(w, { 'README.md': 'hello\n' });
  put(join(w.repo, 'notes.md'), `${COPIED}\n`);
  git(w, 'add', '-A');
  const run = guard(w, ['--staged'], { env: { FY_HOME_CONTENT_OK: 'abcdef1:scenes/zebrafish-main.json:3' } });
  expect(run.code).toBe(1);
  expect(run.out).toContain('matched no line');
  expect(run.out.toLowerCase()).not.toContain('zebrafish');
});
