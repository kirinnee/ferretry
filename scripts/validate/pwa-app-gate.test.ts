import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repository } from './release-guards-kit.ts';

// scripts/ci/pwa-app-gate.sh (which way in a run is, and whether it may go on) and scripts/ci/pwa-release-public.sh (wait for a public
// release with all its files), against a fake `gh` and a throwaway git repository. Nothing here reaches GitHub.

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

const GATE = join(repository, 'scripts/ci/pwa-app-gate.sh');
const PUBLIC = join(repository, 'scripts/ci/pwa-release-public.sh');

/** A fake `gh`: what it prints for each call comes from files in its folder, so a test sets them and nothing else. */
function fakeGh(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'pwa-app-gate-'));
  scratch.push(directory);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  writeFileSync(
    join(directory, 'gh'),
    `#!/usr/bin/env bash
d="$(dirname "$0")"
case "$*" in
  *"/releases/tags/"*) [[ -f $d/release.json ]] || { cat "$d/release.err" >&2; exit 1; }; cat "$d/release.json" ;;
  "release download"*) cat "$d/checksums.txt" ;;
  *"/releases --paginate"*) [[ -f $d/releases.fail ]] && { echo "HTTP 502" >&2; exit 1; }; cat "$d/releases.txt" ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(join(directory, 'gh'), 0o755);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

/** A repository whose `origin/main` is the first commit; returns the first commit and a second one that is NOT on main. */
function repositoryWithMain() {
  const directory = mkdtempSync(join(tmpdir(), 'pwa-app-gate-git-'));
  scratch.push(directory);
  git(directory, 'init', '-q');
  git(directory, 'commit', '-q', '--allow-empty', '-m', 'one');
  const onMain = git(directory, 'rev-parse', 'HEAD');
  git(directory, 'update-ref', 'refs/remotes/origin/main', onMain);
  git(directory, 'commit', '-q', '--allow-empty', '-m', 'two');
  const offMain = git(directory, 'rev-parse', 'HEAD');
  return { directory, onMain, offMain };
}

function run(script: string, args: string[], env: Record<string, string>, ghDirectory: string, cwd: string) {
  const output = join(ghDirectory, 'out');
  writeFileSync(output, '');
  const result = Bun.spawnSync(['bash', script, ...args], {
    cwd,
    env: {
      PATH: `${ghDirectory}:${process.env.PATH ?? ''}`,
      HOME: ghDirectory,
      REPOSITORY: 'o/r',
      FY_APP_MAJOR: '5',
      GITHUB_OUTPUT: output,
      ...env,
    },
  });
  const written = Object.fromEntries(
    readFileSync(output, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => line.split('=') as [string, string]),
  );
  return { status: result.exitCode, text: result.stdout.toString() + result.stderr.toString(), written };
}

describe('the way in: a push to the preview ref', () => {
  const preview = { GITHUB_REF: 'refs/heads/rebuild/preview', GITHUB_REF_NAME: 'rebuild/preview' };

  test('deploys while no stable release of major 5 exists (a 4.x release does not count)', () => {
    const gh = fakeGh({ 'releases.txt': 'v4.297.4\nv4.297.3\n' });
    const result = run(GATE, [], preview, gh, gh);
    expect(result.status).toBe(0);
    expect(result.written).toEqual({ mode: 'preview', go: 'true' });
  });

  test('deploys nothing, and stays green, once a stable release of major 5 or higher exists', () => {
    for (const newest of ['v5.0.0', 'v5.2.1', 'v6.0.0']) {
      const gh = fakeGh({ 'releases.txt': `${newest}\nv4.297.4\n` });
      const result = run(GATE, [], preview, gh, gh);
      expect(result.status).toBe(0);
      expect(result.written).toEqual({ mode: 'preview', go: 'false' });
      expect(result.text).toContain(`release ${newest}`);
    }
  });

  test('is RED when GitHub cannot be read: no deploy on a guess', () => {
    const gh = fakeGh({ 'releases.fail': '' });
    const result = run(GATE, [], preview, gh, gh);
    expect(result.status).toBe(1);
    expect(result.written.go).toBeUndefined();
    expect(result.text).toContain('could not read the releases');
  });
});

describe('the way in: a release tag', () => {
  const tag = (name: string, sha: string) => ({
    GITHUB_REF: `refs/tags/${name}`,
    GITHUB_REF_NAME: name,
    GITHUB_SHA: sha,
  });

  test('a stable tag of major 5 on main goes on', () => {
    const { directory, onMain } = repositoryWithMain();
    const gh = fakeGh({});
    const result = run(GATE, [], tag('v5.0.0', onMain), gh, directory);
    expect(result.status).toBe(0);
    expect(result.written).toEqual({ mode: 'release', go: 'true' });
  });

  test('a stable tag of major 5 that is NOT on main is refused (red)', () => {
    const { directory, offMain } = repositoryWithMain();
    const gh = fakeGh({});
    const result = run(GATE, [], tag('v5.0.0', offMain), gh, directory);
    expect(result.status).toBe(1);
    expect(result.written.go).toBeUndefined();
    expect(result.text).toContain('is not on origin/main');
  });

  test.each([
    ['a release candidate', 'v5.0.0-rc.1'],
    ['a 4.x repair', 'v4.298.0'],
    ['a later major', 'v6.0.0'],
    ['a tag that is not vX.Y.Z', 'v5.0'],
  ])('%s skips quietly (green) with the reason', (_name, name) => {
    const { directory, onMain } = repositoryWithMain();
    const gh = fakeGh({});
    const result = run(GATE, [], tag(name, onMain), gh, directory);
    expect(result.status).toBe(0);
    expect(result.written).toEqual({ mode: 'release', go: 'false' });
    expect(result.text).toContain('nothing to deploy');
  });

  test('a deleted ref and an unknown ref', () => {
    const gh = fakeGh({});
    expect(run(GATE, [], { GITHUB_REF: 'refs/tags/v5.0.0', DELETED: 'true' }, gh, gh).written).toEqual({
      mode: 'none',
      go: 'false',
    });
    expect(run(GATE, [], { GITHUB_REF: 'refs/heads/main' }, gh, gh).status).toBe(1);
  });
});

describe('waiting for a release to be public with all its files', () => {
  const release = (extra: Record<string, unknown> = {}, names = ['checksums.txt', 'install.sh', 'fy_linux_amd64']) =>
    JSON.stringify({ draft: false, prerelease: false, assets: names.map(name => ({ name })), ...extra });
  const checksums = 'aaaa  fy_linux_amd64\nbbbb  install.sh\n';
  const now = { FY_RELEASE_WAIT_SECONDS: '0', FY_RELEASE_POLL_SECONDS: '0' };

  test('a public release with every file passes', () => {
    const gh = fakeGh({ 'release.json': release(), 'checksums.txt': checksums });
    expect(run(PUBLIC, ['v5.0.0'], now, gh, gh).status).toBe(0);
  });

  test.each([
    ['a draft', { 'release.json': release({ draft: true }), 'checksums.txt': checksums }, 'draft or a pre-release'],
    [
      'a pre-release',
      { 'release.json': release({ prerelease: true }), 'checksums.txt': checksums },
      'draft or a pre-release',
    ],
    [
      'a missing install.sh',
      { 'release.json': release({}, ['checksums.txt', 'fy_linux_amd64']), 'checksums.txt': checksums },
      'install.sh is not an asset yet',
    ],
    [
      'a file checksums.txt names that is not there',
      { 'release.json': release({}, ['checksums.txt', 'install.sh']), 'checksums.txt': checksums },
      'fy_linux_amd64 (named in checksums.txt) is not an asset yet',
    ],
    ['a release that does not exist yet', { 'release.err': 'gh: Not Found (HTTP 404)' }, 'does not exist yet'],
  ])('%s ends red once the wait is over', (_name, files, reason) => {
    const gh = fakeGh(files);
    const result = run(PUBLIC, ['v5.0.0'], now, gh, gh);
    expect(result.status).toBe(1);
    expect(result.text).toContain(reason);
  });

  test('a release without a .sig is public: the signature is not waited for', () => {
    const gh = fakeGh({ 'release.json': release(), 'checksums.txt': checksums });
    expect(run(PUBLIC, ['v5.0.0'], now, gh, gh).status).toBe(0);
  });

  test('one bad answer from GitHub does not end the run: it asks again and then passes', () => {
    const gh = fakeGh({ 'release.json': release(), 'checksums.txt': checksums, flaky: '' });
    // The first call fails once (HTTP 502), the second answers.
    writeFileSync(
      join(gh, 'gh'),
      `#!/usr/bin/env bash\nd="$(dirname "$0")"\ncase "$*" in\n  *"/releases/tags/"*) if [[ -f $d/flaky ]]; then rm "$d/flaky"; echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi; cat "$d/release.json" ;;\n  "release download"*) cat "$d/checksums.txt" ;;\n  *) exit 2 ;;\nesac\n`,
    );
    const result = run(PUBLIC, ['v5.0.0'], { FY_RELEASE_WAIT_SECONDS: '60', FY_RELEASE_POLL_SECONDS: '0' }, gh, gh);
    expect(result.status).toBe(0);
    expect(result.text).toContain('asking again');
  });

  test('GitHub answering wrongly for the whole bad window ends red', () => {
    const gh = fakeGh({ 'release.err': 'gh: Server Error (HTTP 502)' });
    const result = run(
      PUBLIC,
      ['v5.0.0'],
      { FY_RELEASE_WAIT_SECONDS: '600', FY_RELEASE_POLL_SECONDS: '0', FY_RELEASE_BAD_SECONDS: '0' },
      gh,
      gh,
    );
    expect(result.status).toBe(1);
    expect(result.text).toContain('GitHub did not answer');
  });
});

describe('the scripts hold their promises', () => {
  test('both are committed executable', () => {
    for (const path of [GATE, PUBLIC]) expect(Bun.spawnSync(['test', '-x', path]).exitCode).toBe(0);
  });
});
