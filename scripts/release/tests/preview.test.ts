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
  test('writes the archives, install.sh, preview.txt and a checksums.txt that vouches for the archives and preview.txt', () => {
    const { dir, next } = repository();
    const out = join(dir, 'out');
    const done = bash(dir, ['assemble', dist(dir), next, '5.0.0', RUN, out]);
    expect(done.code).toBe(0);
    for (const name of [...ARCHIVES, 'install.sh', 'preview.txt', 'checksums.txt']) {
      expect(existsSync(join(out, name))).toBe(true);
    }
    const preview = readFileSync(join(out, 'preview.txt'), 'utf8');
    expect(preview).toContain(`commit=${next}\n`);
    expect(preview).toContain('version=5.0.0\n');
    expect(preview).toContain(`run=${RUN}\n`);
    const check = Bun.spawnSync(['sha256sum', '-c', 'checksums.txt'], { cwd: out });
    expect(check.exitCode).toBe(0);
    const names = readFileSync(join(out, 'checksums.txt'), 'utf8')
      .trim()
      .split('\n')
      .map(line => line.split(/\s+/)[1]);
    expect(names).toEqual([...ARCHIVES, 'preview.txt']);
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
