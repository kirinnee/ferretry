/**
 * `scripts/release/merge-check.sh`: the read-only check run just before the 5.0 merge commit goes to main. Small real git
 * repositories stand in for GitHub (a bare repository is `origin`); the live app's manifest is a file. Each of the five
 * checks has a case that turns it red on its own, and one case proves the script fetches `main` at that minute.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '..', 'merge-check.sh');
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, env: ENV });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function write(work: string, path: string, text: string): void {
  mkdirSync(join(work, path, '..'), { recursive: true });
  writeFileSync(join(work, path), text);
}

function commit(work: string, message: string): string {
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '--allow-empty', '-m', message);
  return git(work, 'rev-parse', 'HEAD');
}

interface World {
  readonly root: string;
  readonly work: string;
  readonly origin: string;
  readonly live: string;
  /** The good merge commit: 5.0's tree, main's Casks/, main merged in with `-s ours`. */
  readonly candidate: string;
  readonly manifest: (commit: string) => string;
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'merge-check-'));
  dirs.push(root);
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  git(root, 'init', '-q', '--bare', origin);
  git(root, 'init', '-q', '-b', 'base', work);
  write(work, 'Casks/ferretry.rb', 'version "4.291.18"\n');
  write(work, 'scripts/release/everyone-major', '4\n');
  write(work, 'app.txt', 'v4\n');
  write(work, 'scripts/ci/hosted-app-origin.sh', "preview_origin='https://app.example.test'\n");
  write(
    work,
    'packages/core/kernel/contract/hosted-app.ts',
    "export const DEFAULT_HOSTED_APP_ORIGIN = 'https://default.example.test';\n",
  );
  commit(work, 'base');
  // main moved on: a newer cask.
  git(work, 'checkout', '-q', '-b', 'main');
  write(work, 'Casks/ferretry.rb', 'version "4.297.4"\n');
  commit(work, 'main: newer cask');
  // the live app's commit, then rebuild/5.0-after with the SAME tree and another commit.
  git(work, 'checkout', '-q', '-b', 'preview', 'base');
  write(work, 'app.txt', 'v5\n');
  const live = commit(work, 'preview: the live app');
  git(work, 'checkout', '-q', '-b', 'rebuild-after', 'base');
  write(work, 'app.txt', 'v5\n');
  commit(work, 'after: same tree, another commit');
  // the candidate: cut from preview, main merged with -s ours, Casks/ from main.
  git(work, 'checkout', '-q', '-b', 'candidate', 'preview');
  git(work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
  git(work, 'checkout', 'main', '--', 'Casks/');
  git(work, 'commit', '-q', '-m', 'merge main');
  const candidate = git(work, 'rev-parse', 'HEAD');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '-q', 'origin', 'main:main', 'rebuild-after:rebuild/5.0-after');
  const manifest = (c: string): string => {
    const path = join(root, `manifest-${c.slice(0, 8)}.json`);
    writeFileSync(path, JSON.stringify({ version: '5.0.0', commit: c }));
    return path;
  };
  return { root, work, origin, live, candidate, manifest };
}

function run(w: World, commit: string, manifest: string, remote = 'origin') {
  const out = Bun.spawnSync(['bash', SCRIPT, commit], {
    cwd: w.work,
    env: { ...ENV, MERGE_CHECK_MANIFEST: manifest, MERGE_CHECK_REMOTE: remote },
  });
  return { code: out.exitCode, text: out.stdout.toString() + out.stderr.toString() };
}

/** A candidate built from `preview` by `build`, starting from a fresh branch. */
function candidateWith(w: World, name: string, build: () => void): string {
  git(w.work, 'checkout', '-q', '-b', name, 'preview');
  build();
  return git(w.work, 'rev-parse', 'HEAD');
}

describe('merge-check.sh', () => {
  test('green: all six lines OK, shas printed, exit 0', () => {
    const w = world();
    const r = run(w, w.candidate, w.manifest(w.live));
    expect(r.code).toBe(0);
    expect(r.text.match(/^OK /gm)?.length).toBe(6);
    expect(r.text).toContain('OK   app address https://app.example.test');
    expect(r.text).not.toContain('FAIL');
    expect(r.text).toContain(`used: commit=${w.candidate}`);
    expect(r.text).toContain(`main=${git(w.work, 'rev-parse', 'main')}`);
  });

  test('red 1: main is not an ancestor', () => {
    const w = world();
    const c = candidateWith(w, 'no-merge', () => {
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      commit(w.work, 'plain commit, main not merged');
    });
    const r = run(w, c, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL main');
  });

  test('red 2: Casks/ differs from main', () => {
    const w = world();
    const c = candidateWith(w, 'old-casks', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '-m', 'merge main, old casks', 'main');
    });
    const r = run(w, c, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL Casks/ differs from main's");
  });

  test('red 3: tree differs from rebuild/5.0-after outside Casks/', () => {
    const w = world();
    const c = candidateWith(w, 'extra-file', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      write(w.work, 'extra.txt', 'x\n');
      commit(w.work, 'merge main plus a stray file');
    });
    const r = run(w, c, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL tree differs');
  });

  test('red 4: the live app commit is not an ancestor, or unreadable, or missing here', () => {
    const w = world();
    git(w.work, 'checkout', '-q', '-b', 'stranger', 'base');
    write(w.work, 'other.txt', 'o\n');
    const stranger = commit(w.work, 'a commit the candidate does not contain');
    const notAncestor = run(w, w.candidate, w.manifest(stranger));
    expect(notAncestor.code).toBe(1);
    expect(notAncestor.text).toContain('FAIL live app commit');
    expect(notAncestor.text).toContain('NOT an ancestor');
    const garbage = join(w.root, 'garbage.json');
    writeFileSync(garbage, 'not json');
    expect(run(w, w.candidate, garbage).text).toContain('unreadable');
    expect(run(w, w.candidate, join(w.root, 'absent.json')).code).toBe(1);
    const unknown = 'f'.repeat(40);
    expect(run(w, w.candidate, w.manifest(unknown)).text).toContain('is not in this repository');
  });

  test('the app address is read from the commit: the script first, then the source default, else red', () => {
    const w = world();
    const noPreview = candidateWith(w, 'no-preview-origin', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      write(w.work, 'scripts/ci/hosted-app-origin.sh', '#!/usr/bin/env bash\n');
      commit(w.work, 'merge main, no preview origin');
    });
    expect(run(w, noPreview, w.manifest(w.live)).text).toContain('OK   app address https://default.example.test');
    const nothing = candidateWith(w, 'no-origin-at-all', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      write(w.work, 'scripts/ci/hosted-app-origin.sh', '#!/usr/bin/env bash\n');
      write(w.work, 'packages/core/kernel/contract/hosted-app.ts', '// nothing\n');
      commit(w.work, 'merge main, no origin anywhere');
    });
    const r = run(w, nothing, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL app address not readable');
  });

  test('red 5: the fact file does not say 4', () => {
    const w = world();
    const c = candidateWith(w, 'major-five', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      write(w.work, 'scripts/release/everyone-major', '5\n');
      commit(w.work, 'merge main, everybody gets 5');
    });
    const r = run(w, c, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL scripts/release/everyone-major is '5'");
  });

  test('a failed fetch fails closed and a missing commit is refused', () => {
    const w = world();
    const r = run(w, w.candidate, w.manifest(w.live), join(w.root, 'nowhere.git'));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL fetch');
    expect(r.text).not.toContain('OK ');
    expect(run(w, 'nosuchrev', w.manifest(w.live)).text).toContain('FAIL commit');
  });

  test('it fetches main at that minute: a main that moved after the candidate was cut fails', () => {
    const w = world();
    git(w.work, 'checkout', '-q', 'main');
    write(w.work, 'Casks/ferretry.rb', 'version "4.297.5"\n');
    commit(w.work, 'main moved on');
    git(w.work, 'push', '-q', 'origin', 'main:main');
    // the local branch name `main` is stale on purpose: reset it, so only the fetch can know the truth
    git(w.work, 'checkout', '-q', 'candidate');
    git(w.work, 'branch', '-f', 'main', 'base');
    const r = run(w, w.candidate, w.manifest(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL main');
    expect(r.text).toContain("FAIL Casks/ differs from main's");
  });
});
