/**
 * `scripts/release/preview.sh`: the rolling 5.0 preview's file set and its publish step, run for real with a stub `gh`
 * that records every call. The release path itself (GitHub) is proven by the first real run; what is held here is every
 * decision the script makes: the file set and its checksums, that only the tag `v5-preview` is ever touched, that the
 * release is created and kept a pre-release and never latest, that checksums.txt is uploaded last, that stale assets go,
 * and that the preview never goes backwards and the tag is never moved.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const SCRIPT = join(REPO_ROOT, 'scripts', 'release', 'preview.sh');
const INSTALL = join(REPO_ROOT, 'scripts', 'release', 'install.sh');
const BUILD_TIME = join(REPO_ROOT, 'scripts', 'ci', 'build-time.sh');
const WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'rolling-preview.yaml');
const ARCHIVES = ['fy_linux_amd64.tar.gz', 'fy_linux_arm64.tar.gz', 'fy_darwin_arm64.tar.gz'];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const sandbox = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-sh-'));
  dirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: string[]): string => {
  const done = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
  expect(done.exitCode).toBe(0);
  return new TextDecoder().decode(done.stdout).trim();
};

/** A repository with two commits, `old` then `new`, holding a copy of install.sh where assemble expects it. */
const repository = (): { readonly dir: string; readonly old: string; readonly next: string } => {
  const dir = sandbox();
  git(dir, 'init', '-q');
  mkdirSync(join(dir, 'scripts', 'release'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'release', 'install.sh'), readFileSync(INSTALL));
  mkdirSync(join(dir, 'scripts', 'ci'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'ci', 'build-time.sh'), readFileSync(BUILD_TIME));
  mkdirSync(join(dir, 'config'));
  writeFileSync(
    join(dir, 'config', 'public-versions.txt'),
    '69.13 | - | A newer thing\n69.12 | 2026-12-31T23:55-08:00 | A thing\n',
  );
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'old');
  const old = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'x'), 'x');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'new');
  return { dir, old, next: git(dir, 'rev-parse', 'HEAD') };
};

const dist = (root: string, names: readonly string[] = ARCHIVES): string => {
  const out = join(root, 'dist');
  mkdirSync(out, { recursive: true });
  for (const name of names) writeFileSync(join(out, name), `archive ${name}`);
  return out;
};

const RUN = 'https://github.com/kirinnee/ferretry/actions/runs/1';
const bash = (cwd: string, args: readonly string[], env: Record<string, string> = {}) => {
  const done = Bun.spawnSync(['bash', SCRIPT, ...args], {
    cwd,
    env: { PATH: `${join(cwd, 'bin')}:${process.env.PATH ?? ''}`, HOME: cwd, ...env },
  });
  return {
    code: done.exitCode,
    out: new TextDecoder().decode(done.stdout),
    err: new TextDecoder().decode(done.stderr),
  };
};

describe('preview.sh assemble', () => {
  test('writes the archives, install.sh, preview.txt and a checksums.txt that vouches for all of them', () => {
    const { dir, next } = repository();
    const out = join(dir, 'out');
    const done = bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, out]);
    expect(done.code).toBe(0);
    for (const name of [...ARCHIVES, 'install.sh', 'preview.txt', 'checksums.txt']) {
      expect(existsSync(join(out, name))).toBe(true);
    }
    const preview = readFileSync(join(out, 'preview.txt'), 'utf8');
    expect(preview).toContain(`commit=${next}\n`);
    // The stamp the programs carry is the time of their commit; a computer compares the two to know that it is behind.
    expect(preview).toContain(`stamp=${git(dir, 'log', '-1', '--format=%ct')}\n`);
    expect(preview).toContain('version=5.0.0\n');
    // The number a person knows it by: the first line of the list, and only for a test build.
    expect(preview).toContain('\nnumber=69.13\n');
    expect(bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, out, 'v5.0.0']).code).toBe(0);
    expect(readFileSync(join(out, 'preview.txt'), 'utf8')).not.toContain('number=');
    expect(bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, out]).code).toBe(0);
    expect(preview).toContain(`run=${RUN}\n`);
    const check = Bun.spawnSync(['sha256sum', '-c', 'checksums.txt'], { cwd: out });
    expect(check.exitCode).toBe(0);
    const names = readFileSync(join(out, 'checksums.txt'), 'utf8')
      .trim()
      .split('\n')
      .map(line => line.split(/\s+/)[1]);
    expect(names).toEqual([...ARCHIVES, 'install.sh', 'preview.txt']);
  });

  test('refuses a list that does not begin with a number: a version nobody can name is not put out', () => {
    const { dir, next } = repository();
    writeFileSync(join(dir, 'config', 'public-versions.txt'), '\n69.13 | - | A newer thing\n');
    const done = bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, join(dir, 'out')]);
    expect(done.code).toBe(1);
    expect(done.err).toContain('does not begin with a number');
  });

  test('refuses a set missing an archive, a short SHA and a version that is not a release number', () => {
    const { dir, next } = repository();
    const out = join(dir, 'out');
    expect(bash(dir, ['assemble', dist(dir, ARCHIVES.slice(0, 2)), next, '5.0.0', RUN, out]).code).toBe(1);
    expect(bash(dir, ['assemble', dist(dir), 'abc123', '5.0.0', RUN, out]).code).toBe(1);
    expect(bash(dir, ['assemble', dist(dir), next, '5.0', RUN, out]).code).toBe(1);
    expect(bash(dir, ['assemble', dist(dir), next, 'banana', RUN, out]).code).toBe(1);
  });
});

describe('preview.sh publish', () => {
  const STUB = join(import.meta.dir, 'gh-stub.sh');

  /** The stateful gh (gh-stub.sh): a directory of state, and a log of every call. */
  const stub = (dir: string): string => {
    const state = join(dir, 'gh-state');
    mkdirSync(join(state, 'assets'), { recursive: true });
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'bin', 'gh'), readFileSync(STUB));
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    return state;
  };

  /** A release that has accepted `commit` (the body field) and holds its files, with the tag and an extra stale asset. */
  const published = (state: string, commit: string, extra: readonly string[] = []): void => {
    writeFileSync(join(state, 'release'), '');
    writeFileSync(join(state, 'tag'), '');
    writeFileSync(join(state, 'body'), `some text\n\naccepted-commit: ${commit}\n`);
    writeFileSync(join(state, 'assets', 'preview.txt'), `commit=${commit}\n`);
    writeFileSync(join(state, 'assets', 'checksums.txt'), 'old');
    for (const name of extra) writeFileSync(join(state, 'assets', name), 'stale');
  };

  const assembled = (dir: string, sha: string): string => {
    const out = join(dir, 'out');
    const done = bash(dir, ['assemble', dist(dir), sha, '5.0.0', RUN, out]);
    expect(done.code).toBe(0);
    return out;
  };

  const publish = (dir: string, out: string, sha: string, state: string, env: Record<string, string> = {}) =>
    bash(dir, ['publish', out, sha], { GITHUB_REPOSITORY: 'o/r', GH_STATE: state, ...env });
  const calls = (state: string): string[] =>
    existsSync(join(state, 'calls.log'))
      ? readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter(Boolean)
      : [];
  const writes = (state: string): string[] =>
    calls(state).filter(call => /^(release (upload|create|edit|delete-asset)|api -X)/u.test(call));
  const assetNames = (state: string): string[] => readdirSync(join(state, 'assets')).sort();

  test('a FIRST publish succeeds: the release creates the tag once on the default branch, and nothing else touches a ref', () => {
    const { dir, next } = repository();
    const state = stub(dir);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, state);
    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    const all = calls(state);
    const create = all.find(call => call.startsWith('release create'));
    expect(create).toContain('v5-preview');
    expect(create).toContain('--prerelease');
    expect(create).toContain('--latest=false');
    expect(create).toContain('--target main');
    expect(create).not.toContain(next);
    expect(all.some(call => call.includes('git/refs'))).toBe(false);
    const uploads = all.filter(call => call.startsWith('release upload'));
    expect(uploads).toHaveLength(ARCHIVES.length + 3);
    expect(uploads.at(-1)).toContain('checksums.txt');
    expect(uploads.every(call => call.includes('--clobber'))).toBe(true);
    expect(all.find(call => call.startsWith('release edit'))).toContain('--latest=false');
    expect(assetNames(state)).toEqual(['checksums.txt', 'install.sh', 'preview.txt', ...ARCHIVES].sort());
    expect(done.out).toContain(next);
  });

  test('the tag is never moved: a later publish makes no ref call, names only v5-preview and deletes stale assets', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, old, ['fy_old_thing.deb']);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, state);
    expect(done.code).toBe(0);
    const all = calls(state);
    for (const call of all) {
      expect(call).not.toMatch(/\bv\d+\.\d+\.\d+/u);
      expect(call).not.toContain('Casks');
      expect(call).not.toContain('git/refs');
    }
    expect(all.some(call => call.startsWith('release create'))).toBe(false);
    expect(all.filter(call => call.startsWith('release delete-asset'))).toEqual([
      'release delete-asset v5-preview fy_old_thing.deb --repo o/r --yes',
    ]);
    expect(readFileSync(join(state, 'assets', 'preview.txt'), 'utf8')).toContain(`commit=${next}`);
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/git push|git tag|git\/refs/u);
  });

  test('a release whose tag already exists is created with --verify-tag and no --target', () => {
    const { dir, next } = repository();
    const state = stub(dir);
    writeFileSync(join(state, 'tag'), '');
    const out = assembled(dir, next);
    expect(publish(dir, out, next, state).code).toBe(0);
    const create = calls(state).find(call => call.startsWith('release create'));
    expect(create).toContain('--verify-tag');
    expect(create).not.toContain('--target');
  });

  test('a 503 on the metadata read stops with NO write at all (only a confirmed 404 counts as "nothing published")', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, old);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, state, { FAIL_READ: '1' });
    expect(done.code).toBe(1);
    expect(done.err).toContain('HTTP 503');
    expect(writes(state)).toEqual([]);
    expect(readFileSync(join(state, 'assets', 'preview.txt'), 'utf8')).toContain(`commit=${old}`);
  });

  test('NEVER BACKWARDS: a commit that does not descend from the published one writes nothing and replaces nothing', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, next);
    const out = assembled(dir, old);
    const done = publish(dir, out, old, state, { PUB_STATUS: 'behind' });
    expect(done.code).toBe(0);
    expect(done.out + done.err).toContain('a newer build');
    expect(writes(state)).toEqual([]);
    expect(readFileSync(join(state, 'assets', 'preview.txt'), 'utf8')).toContain(`commit=${next}`);
    expect(publish(dir, out, old, state, { PUB_STATUS: 'diverged' }).code).toBe(0);
    expect(writes(state)).toEqual([]);
  });

  test('a commit that is not on rebuild/5.0-after now writes nothing and fails', () => {
    const { dir, next } = repository();
    const state = stub(dir);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, state, { BRANCH_STATUS: 'diverged' });
    expect(done.code).toBe(1);
    expect(done.err).toContain('is not on rebuild/5.0-after');
    expect(writes(state)).toEqual([]);
  });

  test('an existing release whose accepted-commit field is missing, repeated or unreadable stops before any write', () => {
    const { dir, next } = repository();
    const state = stub(dir);
    published(state, next);
    const out = assembled(dir, next);
    for (const body of [
      'no field here\n',
      'accepted-commit: garbage\n',
      `accepted-commit: ${next}\naccepted-commit: ${next}\n`,
      `accepted-commit: ${next.slice(0, 12)}\n`,
    ]) {
      writeFileSync(join(state, 'body'), body);
      const done = publish(dir, out, next, state);
      expect(done.code).toBe(1);
      expect(done.err).toContain('accepted-commit');
      expect(writes(state)).toEqual([]);
    }
  });

  test('the accepted commit is read from the body, never from preview.txt', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, next);
    rmSync(join(state, 'assets', 'preview.txt'));
    const out = assembled(dir, old);
    expect(publish(dir, out, old, state, { PUB_STATUS: 'behind' }).code).toBe(0);
    expect(writes(state)).toEqual([]);
    expect(calls(state).some(call => call.includes('--pattern preview.txt'))).toBe(false);
  });

  test('an interrupted metadata replacement cannot let an older run win: it writes nothing, and a retry at the accepted commit repairs the preview', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, old);
    const older = assembled(dir, old);
    const newer = join(dir, 'newer');
    expect(bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, newer]).code).toBe(0);

    // The newer run advances the accepted commit, then its preview.txt replacement fails after the old one is deleted.
    const broken = publish(dir, newer, next, state, { FAIL_UPLOAD: 'preview.txt' });
    expect(broken.code).toBe(1);
    expect(existsSync(join(state, 'assets', 'preview.txt'))).toBe(false);
    expect(readFileSync(join(state, 'body'), 'utf8')).toContain(`accepted-commit: ${next}`);

    // An older run, arriving now: its compare against the accepted commit says behind. ZERO writes, nothing replaced.
    const before = writes(state).length;
    const stale = publish(dir, older, old, state, { PUB_STATUS: 'behind' });
    expect(stale.code).toBe(0);
    expect(stale.out + stale.err).toContain('a newer build');
    expect(writes(state)).toHaveLength(before);
    expect(existsSync(join(state, 'assets', 'preview.txt'))).toBe(false);

    // The retry at the accepted commit is the same commit, so it proceeds, and repairs the files.
    const retry = publish(dir, newer, next, state);
    expect(retry.code).toBe(0);
    expect(readFileSync(join(state, 'assets', 'preview.txt'), 'utf8')).toContain(`commit=${next}`);
    expect(readFileSync(join(state, 'body'), 'utf8')).toContain(`accepted-commit: ${next}`);
  });

  test('the accepted commit is written at creation and advanced before the first asset is replaced', () => {
    const { dir, old, next } = repository();
    const first = stub(dir);
    const firstOut = assembled(dir, next);
    expect(publish(dir, firstOut, next, first).code).toBe(0);
    const created = calls(first).find(call => call.startsWith('release create')) ?? '';
    expect(created).toContain('--notes-file');
    expect(readFileSync(join(first, 'body'), 'utf8')).toContain(`accepted-commit: ${next}`);

    rmSync(first, { recursive: true, force: true });
    const state = stub(dir);
    published(state, old);
    expect(publish(dir, firstOut, next, state).code).toBe(0);
    const order = calls(state).filter(call => /^release (edit|upload)/u.test(call));
    expect(order[0]).toMatch(/^release edit .*--notes-file/u);
    expect(order.slice(1).every(call => call.startsWith('release upload'))).toBe(true);
  });

  describe('a stable release takes the page over', () => {
    const release = (options: { readonly wrong?: string } = {}) => {
      const { dir, old, next } = repository();
      const state = stub(dir);
      published(state, old, ['fy_old_thing.deb']);
      const stable = join(state, 'stable');
      mkdirSync(stable);
      const sums = ARCHIVES.map(name => {
        writeFileSync(join(stable, name), `release ${name}`);
        const sum = new Bun.CryptoHasher('sha256').update(`release ${name}`).digest('hex');
        return `${name === options.wrong ? '0'.repeat(64) : sum}  ${name}`;
      });
      writeFileSync(join(stable, 'checksums.txt'), `${sums.join('\n')}\n${'1'.repeat(64)}  fy_5.0.1.rpm\n`);
      const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '9', GH_STATE: state };
      const out = join(dir, 'out');
      const take = (tag = 'v5.0.1', sha = next) => bash(dir, ['release', tag, out], { ...env, GITHUB_SHA: sha });
      return { dir, old, next, state, out, take, env };
    };

    test('its own archives, and a preview.txt whose stamp every follower compares', () => {
      const { dir, next, state, out, take } = release();
      expect(take().code).toBe(0);
      const preview = readFileSync(join(out, 'preview.txt'), 'utf8');
      expect(preview).toContain(`commit=${next}\nstamp=${git(dir, 'log', '-1', '--format=%ct')}\nversion=5.0.1\n`);
      expect(preview).toEndWith('release=v5.0.1\n');
      expect(readFileSync(join(out, ARCHIVES[0] ?? ''), 'utf8')).toBe(`release ${ARCHIVES[0]}`);
      expect(publish(dir, out, next, state).code).toBe(0);
      expect(assetNames(state)).toEqual(['checksums.txt', 'install.sh', 'preview.txt', ...ARCHIVES].sort());
      expect(readFileSync(join(state, 'body'), 'utf8')).toContain('now holds the release `v5.0.1`, not a test build');
      expect(readFileSync(join(state, 'body'), 'utf8')).toContain(`accepted-commit: ${next}\n`);
      const edited = calls(state).find(call => call.startsWith('release edit')) ?? '';
      expect(edited).toContain('--prerelease --latest=false');
      expect(edited).toContain('--title v5.0.1, for computers that followed the 5.0 preview');
    });

    test('it must be on main, not on rebuild/5.0-after', () => {
      const { dir, next, state, out, take } = release();
      expect(take().code).toBe(0);
      expect(publish(dir, out, next, state, { BRANCH_STATUS: 'diverged' }).code).toBe(0);
      const done = publish(dir, out, next, state, { MAIN_STATUS: 'diverged' });
      expect([done.code, done.err]).toEqual([1, expect.stringContaining('is not on main')]);
    });

    test('one that does not hold the published build is red, for no computer would ever get it; one that is only older is skipped', () => {
      const { dir, next, state, out, take } = release();
      expect(take().code).toBe(0);
      const done = publish(dir, out, next, state, { PUB_STATUS: 'diverged' });
      expect([done.code, done.err]).toEqual([1, expect.stringContaining('does not descend from the published build')]);
      expect(publish(dir, out, next, state, { PUB_STATUS: 'behind' }).code).toBe(0);
      expect(writes(state)).toEqual([]);
    });

    test('a file that is not the one of its checksum, a candidate, or a checkout of other code: nothing is made', () => {
      const wrong = release({ wrong: ARCHIVES[1] ?? '' });
      expect(wrong.take().err).toContain(`${ARCHIVES[1]} of v5.0.1 is missing or is not the one of its checksum`);
      expect(existsSync(wrong.out)).toBe(false);
      const it = release();
      expect(it.take('v5.0.1-rc.1').err).toContain('is not a stable release');
      expect(it.take('v5.0.1', it.old).err).toContain('this checkout is not v5.0.1');
      expect(existsSync(it.out)).toBe(false);
    });
  });

  test('the same commit again is a clean re-publish, not a refusal', () => {
    const { dir, next } = repository();
    const state = stub(dir);
    published(state, next);
    const out = assembled(dir, next);
    expect(publish(dir, out, next, state).code).toBe(0);
    expect(calls(state).some(call => call.startsWith('release upload'))).toBe(true);
  });

  test('it fails loudly when GitHub would name v5-preview the latest release, or it is not a pre-release', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    published(state, old);
    const out = assembled(dir, next);
    const latest = publish(dir, out, next, state, { LATEST: 'v5-preview' });
    expect(latest.code).toBe(1);
    expect(latest.err).toContain('latest release');
    const notPre = publish(dir, out, next, state, { PRERELEASE: 'false' });
    expect(notPre.code).toBe(1);
    expect(notPre.err).toContain('not marked as a pre-release');
  });

  test('a preview.txt for another commit is refused before any call', () => {
    const { dir, old, next } = repository();
    const state = stub(dir);
    const out = assembled(dir, next);
    expect(publish(dir, out, old, state).code).toBe(1);
    expect(calls(state)).toEqual([]);
  });

  test('the stub is faithful: a duplicate ref POST is the 422 GitHub answers', () => {
    const { dir } = repository();
    const state = stub(dir);
    writeFileSync(join(state, 'tag'), '');
    const done = Bun.spawnSync([join(dir, 'bin', 'gh'), 'api', '-X', 'POST', 'repos/o/r/git/refs', '-f', 'ref=x'], {
      env: { ...process.env, GH_STATE: state },
    });
    expect(done.exitCode).toBe(1);
  });
});

describe('preview.sh find', () => {
  const RUN_OK = { id: 7, status: 'completed', event: 'push', head_branch: 'rebuild/5.0-after' };
  type Run = Partial<typeof RUN_OK> & { readonly fork?: true; readonly otherCommit?: true };
  const BUILT = {
    name: 'Rolling preview / Build the preview',
    conclusion: 'success',
    started_at: '2026-12-23T06:42:42Z',
    completed_at: '2026-12-23T06:45:41Z',
  };
  const ARTIFACT = { id: 41, expired: false, created_at: '2026-12-23T06:45:39Z' };

  /**
   * GitHub's answers as files and a `gh` that runs the script's own `--jq` over them, so every condition in it is judged for real.
   * The app commit is the kit's: a merge that changes nothing, whose first parent is the build's commit.
   */
  const scene = (
    options: {
      readonly runs?: readonly Run[];
      readonly jobs?: readonly object[];
      readonly artifacts?: readonly object[];
      /** Commits GitHub says are not on the base branch. */
      readonly offBranch?: 'all';
      readonly appChanges?: true;
      readonly unreadable?: 'runs' | 'jobs' | 'artifacts' | 'compare';
    } = {},
  ) => {
    const { dir, old, next } = repository();
    git(dir, 'checkout', '-q', '-b', 'side', old);
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'the live app');
    const live = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '--detach', next);
    git(dir, 'merge', '-q', '-s', 'ours', '--no-edit', live);
    if (options.appChanges) {
      writeFileSync(join(dir, 'x'), 'changed');
      git(dir, 'commit', '-q', '-a', '--amend', '-m', 'an app with a change of its own');
    }
    const app = git(dir, 'rev-parse', 'HEAD');
    const state = join(dir, 'answers');
    mkdirSync(state);
    mkdirSync(join(dir, 'bin'), { recursive: true });
    const answer = (name: string, value: unknown): void => writeFileSync(join(state, name), JSON.stringify(value));
    answer('runs', {
      workflow_runs: (options.runs ?? [{}]).map(({ fork, otherCommit, ...run }) => ({
        ...RUN_OK,
        ...run,
        head_sha: otherCommit ? old : next,
        repository: { id: 1 },
        head_repository: { id: fork ? 2 : 1 },
      })),
    });
    answer('jobs', { jobs: options.jobs ?? [{ name: 'Guard', conclusion: 'success' }, BUILT] });
    answer('artifacts', { artifacts: options.artifacts ?? [ARTIFACT] });
    writeFileSync(
      join(dir, 'bin', 'gh'),
      `#!/usr/bin/env bash
echo "$*" >>'${state}/calls.log'
[[ $1 == api ]] || exit 9
shift
[[ $1 != --paginate ]] || shift
case "$1" in
repos/o/r/compare/${next}...rebuild/5.0-after) name=compare; body='{"status":"${options.offBranch === 'all' ? 'diverged' : 'ahead'}"}' ;;
repos/o/r/compare/*) name=compare; body='{"status":"diverged"}' ;;
"repos/o/r/actions/workflows/int-after.yaml/runs?branch=rebuild/5.0-after&head_sha=${next}&per_page=100") name=runs ;;
"repos/o/r/actions/runs/"*"/jobs?per_page=100") name=jobs ;;
"repos/o/r/actions/runs/"*"/artifacts?name=rolling-preview&per_page=100") name=artifacts ;;
*) echo "unexpected call: $1" >&2; exit 9 ;;
esac
[[ $name != '${options.unreadable ?? 'none'}' ]] || { echo 'gh: HTTP 503' >&2; exit 1; }
[[ $2 == --jq ]] || exit 9
if [[ -n \${body:-} ]]; then jq -r "$3" <<<"$body"; else jq -r "$3" '${state}/'"$name"; fi
`,
    );
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    const find = (env: Record<string, string> = {}) =>
      bash(dir, ['find', app], {
        GITHUB_REPOSITORY: 'o/r',
        PREVIEW_WAIT_SECONDS: '0',
        PREVIEW_POLL_SECONDS: '0.1',
        ...env,
      });
    return { find, next, state };
  };

  test("the kit's merge changes nothing: its first parent's build, by run and artifact id, and nothing is written", () => {
    const { find, next, state } = scene();
    expect(find()).toMatchObject({ code: 0, out: `sha=${next}\nrun=7\nartifact=41\n` });
    expect(readFileSync(join(state, 'calls.log'), 'utf8')).not.toMatch(/-X|--method|release/u);
  });

  test('an app that is not the code of a base commit has no build: refused before any run is read', () => {
    for (const options of [{ appChanges: true }, { offBranch: 'all' }] as const) {
      const { find, state } = scene(options);
      const done = find();
      expect(done).toMatchObject({ code: 1, out: '' });
      expect(done.err).toContain('there is no build that goes with this app');
      expect(readFileSync(join(state, 'calls.log'), 'utf8')).not.toContain('actions/');
    }
  });

  test('an artifact of the right name from the wrong place is never taken', () => {
    for (const run of [
      { fork: true },
      { event: 'pull_request' },
      { head_branch: 'rebuild/preview' },
      { otherCommit: true },
    ] as const) {
      const done = scene({ runs: [run] }).find();
      expect(done).toMatchObject({ code: 1, out: '' });
      expect(done.err).toContain('holds a build');
    }
  });

  test('a run whose build job was red, skipped or missing, or whose artifact is gone, has no build', () => {
    for (const options of [
      { jobs: [{ ...BUILT, conclusion: 'failure' }] },
      { jobs: [{ ...BUILT, conclusion: 'skipped' }] },
      { jobs: [{ name: 'Guard', conclusion: 'success' }] },
      { artifacts: [{ ...ARTIFACT, expired: true }] },
      { artifacts: [] },
      { runs: [] },
    ])
      expect(scene(options).find()).toMatchObject({ code: 1, out: '' });
  });

  test('only what the green build job made itself counts, and two of them are refused, never chosen between', () => {
    const early = { ...ARTIFACT, id: 40, created_at: '2026-12-23T06:42:41Z' };
    const late = { ...ARTIFACT, id: 99, created_at: '2026-12-23T06:45:42Z' };
    const { find, next } = scene({ artifacts: [early, ARTIFACT, late] });
    expect(find().out).toBe(`sha=${next}\nrun=7\nartifact=41\n`);
    expect(scene({ artifacts: [early, late] }).find()).toMatchObject({ code: 1, out: '' });
    for (const twin of [{ id: 43 }, { id: 43, expired: true }]) {
      const done = scene({ artifacts: [ARTIFACT, { ...ARTIFACT, ...twin }] }).find();
      expect(done).toMatchObject({ code: 1, out: '' });
      expect(done.err).toContain('refusing to choose');
    }
  });

  test('a run still going is waited for, and not for ever', () => {
    const pending = { runs: [{ status: 'in_progress' }], jobs: [{ ...BUILT, conclusion: null }] };
    const late = scene(pending).find();
    expect(late).toMatchObject({ code: 1, out: '' });
    expect(late.err).toContain('is not ready after 0 s');
    const { find, next, state } = scene(pending);
    // The build turns green while the script waits: the second look at the jobs answers so.
    writeFileSync(
      join(state, '..', 'bin', 'sleep'),
      `#!/bin/sh\necho '${JSON.stringify({ jobs: [BUILT] })}' >'${state}/jobs'\n`,
    );
    chmodSync(join(state, '..', 'bin', 'sleep'), 0o755);
    expect(find({ PREVIEW_WAIT_SECONDS: '60' }).out).toBe(`sha=${next}\nrun=7\nartifact=41\n`);
  });

  test('an answer GitHub does not give is a failure, never "there is none"', () => {
    for (const unreadable of ['compare', 'runs', 'jobs', 'artifacts'] as const) {
      const done = scene({ unreadable }).find();
      expect(done).toMatchObject({ code: 1, out: '' });
      expect(done.err).toContain('could not');
    }
  });

  test('the names it looks for are the names the workflows use', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    const intAfter = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'int-after.yaml'), 'utf8');
    const rolling = readFileSync(WORKFLOW, 'utf8');
    const caller = /\n {2}preview:\n {4}name: (.+)\n/u.exec(intAfter)?.[1];
    const callee = /\n {2}build:\n {4}name: (.+)\n/u.exec(rolling)?.[1];
    expect(script).toContain(`\nBUILD_JOB='${caller} / ${callee}'\n`);
    expect(script).toContain(`\nBUILD_ARTIFACT='${/ name: (rolling-\S+)\n/u.exec(rolling)?.[1]}'\n`);
  });
});

describe('preview.sh check', () => {
  const sha = 'a'.repeat(40);
  /** A whole build as `assemble` makes it, then `damage`d; checked as the deploy checks it. */
  const checked = (damage: (out: string) => void = () => {}, run = '1') => {
    const { dir } = repository();
    const out = join(dir, 'out');
    expect(bash(dir, ['assemble', dist(dir), sha, '5.0.0', RUN, out]).code).toBe(0);
    damage(out);
    return bash(dir, ['check', out, sha, run]);
  };
  const archive = 'fy_linux_arm64.tar.gz';

  test('what assemble makes is whole', () => {
    expect(checked()).toMatchObject({ code: 0 });
  });

  test('a missing, empty, extra or changed file, another run, another commit or another installer is refused', () => {
    for (const [damage, words] of [
      [(out: string) => rmSync(join(out, archive)), "exactly the release's files"],
      [(out: string) => writeFileSync(join(out, archive), ''), "exactly the release's files"],
      [(out: string) => writeFileSync(join(out, 'more'), 'x'), "exactly the release's files"],
      [(out: string) => writeFileSync(join(out, archive), 'cut'), 'does not match its checksum'],
      [(out: string) => writeFileSync(join(out, 'preview.txt'), `commit=${sha}\n`), 'does not match its checksum'],
      [(out: string) => writeFileSync(join(out, 'install.sh'), 'exit 0'), 'does not match its checksum'],
      [
        (out: string) => {
          writeFileSync(join(out, 'install.sh'), 'exit 0');
          const sum = new Bun.CryptoHasher('sha256').update('exit 0').digest('hex');
          const lines = readFileSync(join(out, 'checksums.txt'), 'utf8').split('\n');
          writeFileSync(
            join(out, 'checksums.txt'),
            lines.map(line => (line.endsWith('  install.sh') ? `${sum}  install.sh` : line)).join('\n'),
          );
        },
        'install.sh is not the one of this code',
      ],
      [
        (out: string) => {
          const lines = readFileSync(join(out, 'checksums.txt'), 'utf8').split('\n');
          writeFileSync(join(out, 'checksums.txt'), lines.filter(line => !line.includes(archive)).join('\n'));
        },
        'checksums.txt does not name exactly',
      ],
    ] as const) {
      const done = checked(damage);
      expect(done.code).toBe(1);
      expect(done.err).toContain(words);
    }
    expect(checked(() => {}, '2').err).toContain('preview.txt does not name');
  });
});

describe('preview.sh live', () => {
  const app = 'b'.repeat(40);
  /** The site's signed record, with the deploy's own verifier replaced by its answer. */
  const live = (commits: readonly string[], signed = true) => {
    const dir = sandbox();
    mkdirSync(join(dir, 'scripts', 'ci'), { recursive: true });
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'answers'), commits.map(commit => `${JSON.stringify({ commit })}\n`).join(''));
    const program = (path: string, body: string): void => {
      writeFileSync(join(dir, path), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(dir, path), 0o755);
    };
    program('scripts/ci/hosted-app-origin.sh', 'echo https://app.example');
    program('scripts/ci/verify-pwa-release.sh', signed ? 'exit 0' : 'exit 1');
    // One answer per look; the last one stays.
    program(
      'bin/curl',
      `while (($# > 1)); do [[ $1 != --output ]] || out=$2; shift; done
[[ $1 == https://app.example/release-manifest.* ]] || exit 9
[[ $1 != *.sig* ]] || { echo signature >"$out"; exit 0; }
[[ -s answers ]] || exit 22
head -n 1 answers >"$out"
[[ $(wc -l <answers) == 1 ]] || sed -i 1d answers`,
    );
    return bash(dir, ['live', app], { PREVIEW_POLL_SECONDS: '0' });
  };

  test('the app is live, at once or after the edges have caught up', () => {
    expect(live([app])).toMatchObject({ code: 0 });
    expect(live(['c'.repeat(40), 'c'.repeat(40), app])).toMatchObject({ code: 0 });
  });

  test('another app is live, the record is not signed, or the site does not answer: refused', () => {
    expect(live(['c'.repeat(40)]).err).toContain(`serves '${'c'.repeat(40)}', not ${app}`);
    for (const done of [live(['c'.repeat(40)]), live([app], false), live([])]) expect(done.code).toBe(1);
  });
});

describe('the three places that spell the tag agree', () => {
  const spelled = (file: string, pattern: RegExp): string | undefined => pattern.exec(readFileSync(file, 'utf8'))?.[1];

  test('preview.sh, install.sh and the workflow name the same tag', () => {
    const inScript = spelled(SCRIPT, /^PREVIEW_TAG='([^']+)'$/mu);
    const inInstaller = spelled(INSTALL, /^ {2}PREVIEW_TAG="([^"]+)"$/mu);
    const inWorkflow = spelled(WORKFLOW, /FY_RELEASE_TAG: (\S+)/u);
    expect(inScript).toBe('v5-preview');
    expect(inInstaller).toBe(inScript);
    expect(inWorkflow).toBe(inScript);
  });

  test('the tag is not a v*.*.* tag, so cd.yaml never runs for it', () => {
    expect('v5-preview').not.toMatch(/^v.*\..*\..*$/u);
  });
});
