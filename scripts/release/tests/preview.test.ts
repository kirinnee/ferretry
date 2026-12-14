/**
 * `scripts/release/preview.sh`: the rolling 5.0 preview's file set and its publish step, run for real with a stub `gh`
 * that records every call. The release path itself (GitHub) is proven by the first real run; what is held here is every
 * decision the script makes: the file set and its checksums, that only the tag `v5-preview` is ever touched, that the
 * release is created and kept a pre-release and never latest, that checksums.txt is uploaded last, that stale assets go,
 * and that the tag never moves backwards.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  /** A `gh` that records its arguments and answers the few reads the script makes from env switches. */
  const stub = (dir: string): string => {
    const log = join(dir, 'gh.log');
    writeFileSync(log, '');
    mkdirSync(join(dir, 'bin'), { recursive: true });
    const body = `#!/bin/sh
echo "$*" >>"$GH_LOG"
case "$*" in
  "api repos/o/r/git/ref/tags/v5-preview --jq .object.sha")
    if [ -f "$GH_LOG.moved" ]; then cat "$GH_LOG.moved"; exit 0; fi
    if [ -n "\${TAG_AT:-}" ]; then echo "\${TAG_AT}"; exit 0; fi
    exit 1 ;;
  "api -X PATCH repos/o/r/git/refs/tags/v5-preview -f sha="*|"api -X POST repos/o/r/git/refs -f ref=refs/tags/v5-preview -f sha="*)
    echo "\${*##*sha=}" | cut -d' ' -f1 >"$GH_LOG.moved"; exit 0 ;;
  "release view v5-preview --repo o/r") [ "\${NO_RELEASE:-}" = 1 ] && exit 1; exit 0 ;;
  "release view v5-preview --repo o/r --json assets --jq .assets[].name") printf '%s\\n' \${ASSETS:-} ; exit 0 ;;
  "release view v5-preview --repo o/r --json isPrerelease --jq .isPrerelease") echo "\${PRERELEASE:-true}"; exit 0 ;;
  "api repos/o/r/releases/latest --jq .tag_name") echo "\${LATEST:-v4.297.0}"; exit 0 ;;
esac
exit 0
`;
    writeFileSync(join(dir, 'bin', 'gh'), body);
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    return log;
  };

  const assembled = (dir: string, sha: string): string => {
    const out = join(dir, 'out');
    const done = bash(dir, ['assemble', dist(dir), sha, '5.0.0', RUN, out]);
    expect(done.code).toBe(0);
    return out;
  };

  const publish = (dir: string, out: string, sha: string, log: string, env: Record<string, string> = {}) =>
    bash(dir, ['publish', out, sha], { GITHUB_REPOSITORY: 'o/r', GH_LOG: log, ...env });
  const calls = (log: string): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean);

  test('a first publish creates a pre-release that is not latest, uploads checksums.txt last and creates the tag', () => {
    const { dir, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, log, { NO_RELEASE: '1' });
    expect(done.code).toBe(0);
    const all = calls(log);
    const create = all.find(call => call.startsWith('release create'));
    expect(create).toContain('v5-preview');
    expect(create).toContain('--prerelease');
    expect(create).toContain('--latest=false');
    expect(create).toContain(`--target ${next}`);
    const uploads = all.filter(call => call.startsWith('release upload'));
    expect(uploads).toHaveLength(ARCHIVES.length + 3);
    expect(uploads.at(-1)).toContain('checksums.txt');
    expect(uploads.every(call => call.includes('--clobber'))).toBe(true);
    expect(
      all.some(call => call.startsWith(`api -X POST repos/o/r/git/refs -f ref=refs/tags/v5-preview -f sha=${next}`)),
    ).toBe(true);
    const edit = all.find(call => call.startsWith('release edit'));
    expect(edit).toContain('--prerelease');
    expect(edit).toContain('--latest=false');
    expect(done.out).toContain(`v5-preview now holds ${next}`);
  });

  test('only the tag v5-preview is ever named, and no v*.*.* tag, cask or other release', () => {
    const { dir, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    expect(publish(dir, out, next, log, { NO_RELEASE: '1' }).code).toBe(0);
    for (const call of calls(log)) {
      expect(call).not.toMatch(/\bv\d+\.\d+\.\d+/u);
      expect(call).not.toContain('Casks');
    }
    const script = readFileSync(SCRIPT, 'utf8');
    expect(script).not.toMatch(/git push|git tag/u);
  });

  test('a later publish moves the tag forward (force) and deletes assets the new set does not name', () => {
    const { dir, old, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    const done = publish(dir, out, next, log, {
      TAG_AT: old,
      ASSETS: 'fy_linux_amd64.tar.gz fy_old_thing.deb checksums.txt',
    });
    expect(done.code).toBe(0);
    const all = calls(log);
    expect(
      all.some(call => call.startsWith(`api -X PATCH repos/o/r/git/refs/tags/v5-preview -f sha=${next} -F force=true`)),
    ).toBe(true);
    expect(all.filter(call => call.startsWith('release delete-asset'))).toEqual([
      'release delete-asset v5-preview fy_old_thing.deb --repo o/r --yes',
    ]);
    expect(all.some(call => call.startsWith('release create'))).toBe(false);
  });

  test('NEVER BACKWARDS: an older commit does not replace a newer one, and publishes nothing', () => {
    const { dir, old, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, old);
    const done = publish(dir, out, old, log, { TAG_AT: next });
    expect(done.code).toBe(0);
    expect(done.out).toContain('a newer build is published');
    expect(calls(log).filter(call => /^(release (upload|create|edit|delete-asset)|api -X)/u.test(call))).toEqual([]);
  });

  test('the same commit again is a clean re-publish, not a refusal', () => {
    const { dir, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    expect(publish(dir, out, next, log, { TAG_AT: next }).code).toBe(0);
    expect(calls(log).some(call => call.startsWith('release upload'))).toBe(true);
  });

  test('it fails loudly when GitHub would name v5-preview the latest release, or it is not a pre-release', () => {
    const { dir, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    const latest = publish(dir, out, next, log, { LATEST: 'v5-preview' });
    expect(latest.code).toBe(1);
    expect(latest.err).toContain('latest release');
    const notPre = publish(dir, out, next, log, { PRERELEASE: 'false' });
    expect(notPre.code).toBe(1);
    expect(notPre.err).toContain('not marked as a pre-release');
  });

  test('a preview.txt for another commit is refused before any call', () => {
    const { dir, old, next } = repository();
    const log = stub(dir);
    const out = assembled(dir, next);
    expect(publish(dir, out, old, log).code).toBe(1);
    expect(calls(log)).toEqual([]);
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
