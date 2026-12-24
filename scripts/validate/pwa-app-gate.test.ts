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

/** A repository with the given lightweight tags, to stand for the remote of git ls-remote --tags. */
function tagsRepo(tags: string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'pwa-app-gate-remote-'));
  scratch.push(directory);
  git(directory, 'init', '-q');
  git(directory, 'commit', '-q', '--allow-empty', '-m', 'one');
  for (const name of tags) git(directory, 'tag', name);
  return directory;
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
  const withTags = (...tags: string[]) => ({ ...preview, FY_REMOTE_URL: tagsRepo(tags) });

  test('deploys while no stable release of major 5 exists (a 4.x release and tag do not count)', () => {
    const gh = fakeGh({ 'releases.txt': 'v4.297.4\nv4.297.3\n' });
    const result = run(GATE, [], withTags('v4.297.4', 'v4.298.0'), gh, gh);
    expect(result.status).toBe(0);
    expect(result.written).toEqual({ mode: 'preview', go: 'true' });
  });

  test('deploys nothing, and stays green, once a stable release of major 5 or higher exists', () => {
    for (const newest of ['v5.0.0', 'v5.2.1', 'v6.0.0']) {
      const gh = fakeGh({ 'releases.txt': `${newest}\nv4.297.4\n` });
      const result = run(GATE, [], withTags(), gh, gh);
      expect(result.status).toBe(0);
      expect(result.written).toEqual({ mode: 'preview', go: 'false' });
      expect(result.text).toContain(`release ${newest}`);
    }
  });

  test('THE PREVIEW ENDS WITH THE TAG: a stable tag of major 5 or higher and NO public release yet deploys nothing, green, with the reason', () => {
    for (const tag of ['v5.0.0', 'v5.3.2', 'v6.0.0']) {
      const gh = fakeGh({ 'releases.txt': 'v4.297.4\n' });
      const result = run(GATE, [], withTags(tag, 'v4.297.4'), gh, gh);
      expect(result.status).toBe(0);
      expect(result.written).toEqual({ mode: 'preview', go: 'false' });
      expect(result.text).toContain(`the tag ${tag}`);
    }
  });

  test('a release candidate tag or a 4.x tag does not end the preview', () => {
    const gh = fakeGh({ 'releases.txt': '' });
    const result = run(GATE, [], withTags('v5.0.0-rc.1', 'v4.298.0', 'v5-preview'), gh, gh);
    expect(result.written).toEqual({ mode: 'preview', go: 'true' });
  });

  test('is RED when the tags cannot be read: no deploy on a guess', () => {
    const gh = fakeGh({ 'releases.txt': '' });
    const result = run(GATE, [], { ...preview, FY_REMOTE_URL: join(gh, 'no-such-repository') }, gh, gh);
    expect(result.status).toBe(1);
    expect(result.written.go).toBeUndefined();
    expect(result.text).toContain('could not read the tags');
  });

  test('is RED when GitHub cannot be read: no deploy on a guess', () => {
    const gh = fakeGh({ 'releases.fail': '' });
    const result = run(GATE, [], withTags(), gh, gh);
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
  const ARCHIVES = [
    'fy_darwin_arm64.tar.gz',
    'fy_linux_amd64.tar.gz',
    'fy_linux_arm64.tar.gz',
    'fy_5.0.0_linux_amd64.deb',
    'fy_5.0.0_linux_amd64.rpm',
    'fy_5.0.0_linux_arm64.deb',
    'fy_5.0.0_linux_arm64.rpm',
  ];
  const hex = 'a'.repeat(64);
  const sums = (names: string[]) => names.map(name => `${hex}  ${name}\n`).join('');
  const asset = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    state: 'uploaded',
    size: 100,
    ...extra,
  });
  const release = (
    extra: Record<string, unknown> = {},
    assets = [...ARCHIVES, 'checksums.txt', 'install.sh'].map(name => asset(name)),
  ) => JSON.stringify({ draft: false, prerelease: false, assets, ...extra });
  const checksums = sums(ARCHIVES);
  const now = { FY_RELEASE_WAIT_SECONDS: '0', FY_RELEASE_POLL_SECONDS: '0' };
  const names = (...skip: string[]) =>
    [...ARCHIVES, 'checksums.txt', 'install.sh'].filter(name => !skip.includes(name));

  test('a public release with every file passes, with no .sig (the signature is not waited for)', () => {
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
      {
        'release.json': release(
          {},
          names('install.sh').map(name => asset(name)),
        ),
        'checksums.txt': checksums,
      },
      'install.sh is not an uploaded, non-empty asset yet',
    ],
    [
      'an asset still being uploaded (state "starter")',
      {
        'release.json': release(
          {},
          names().map(name => asset(name, name === 'install.sh' ? { state: 'starter' } : {})),
        ),
        'checksums.txt': checksums,
      },
      'install.sh is not an uploaded, non-empty asset yet',
    ],
    [
      'an asset of size 0',
      {
        'release.json': release(
          {},
          names().map(name => asset(name, name === 'fy_linux_amd64.tar.gz' ? { size: 0 } : {})),
        ),
        'checksums.txt': checksums,
      },
      'fy_linux_amd64.tar.gz (named in checksums.txt) is not an uploaded, non-empty asset yet',
    ],
    [
      'a file checksums.txt names that is not there',
      {
        'release.json': release(
          {},
          names('fy_linux_arm64.tar.gz').map(name => asset(name)),
        ),
        'checksums.txt': checksums,
      },
      'fy_linux_arm64.tar.gz (named in checksums.txt) is not an uploaded, non-empty asset yet',
    ],
    ['an EMPTY checksums.txt', { 'release.json': release(), 'checksums.txt': '' }, 'checksums.txt is empty'],
    [
      'a CUT-OFF checksums.txt (the last line ends in the middle of the hash)',
      { 'release.json': release(), 'checksums.txt': `${checksums}${'b'.repeat(20)}` },
      'checksums.txt has a line that is not a checksum and a name',
    ],
    [
      'a checksums.txt that is not hex',
      { 'release.json': release(), 'checksums.txt': checksums.replace(hex, 'z'.repeat(64)) },
      'checksums.txt has a line that is not a checksum and a name',
    ],
    [
      'a checksums.txt that names no archive of one platform',
      { 'release.json': release(), 'checksums.txt': sums(ARCHIVES.filter(name => name !== 'fy_darwin_arm64.tar.gz')) },
      'checksums.txt does not name fy_darwin_arm64.tar.gz',
    ],
    [
      'a checksums.txt with no .rpm at all',
      { 'release.json': release(), 'checksums.txt': sums(ARCHIVES.filter(name => !name.endsWith('.rpm'))) },
      'checksums.txt names no amd64 .rpm package, checksums.txt names no arm64 .rpm package',
    ],
    [
      'a checksums.txt with no arm64 .deb',
      {
        'release.json': release(),
        'checksums.txt': sums(ARCHIVES.filter(name => name !== 'fy_5.0.0_linux_arm64.deb')),
      },
      'checksums.txt names no arm64 .deb package',
    ],
    [
      'a checksums.txt with no amd64 .rpm',
      {
        'release.json': release(),
        'checksums.txt': sums(ARCHIVES.filter(name => name !== 'fy_5.0.0_linux_amd64.rpm')),
      },
      'checksums.txt names no amd64 .rpm package',
    ],
    ['a release that does not exist yet', { 'release.err': 'gh: Not Found (HTTP 404)' }, 'does not exist yet'],
  ])('%s ends red once the wait is over', (_name, files, reason) => {
    const gh = fakeGh(files);
    const result = run(PUBLIC, ['v5.0.0'], now, gh, gh);
    expect(result.status).toBe(1);
    expect(result.text).toContain(reason);
  });

  test('a release whose files arrive later is waited for and then passes', () => {
    const gh = fakeGh({ 'release.json': release(), 'checksums.txt': '', slow: '' });
    writeFileSync(
      join(gh, 'gh'),
      `#!/usr/bin/env bash\nd="$(dirname "$0")"\ncase "$*" in\n  *"/releases/tags/"*) cat "$d/release.json" ;;\n  "release download"*) if [[ -f $d/slow ]]; then rm "$d/slow"; : ; else cat "$d/full"; fi ;;\n  *) exit 2 ;;\nesac\n`,
    );
    writeFileSync(join(gh, 'full'), checksums);
    const result = run(PUBLIC, ['v5.0.0'], { FY_RELEASE_WAIT_SECONDS: '60', FY_RELEASE_POLL_SECONDS: '0' }, gh, gh);
    expect(result.status).toBe(0);
    expect(result.text).toContain('checksums.txt is empty');
  });

  const flaky = (first: string) => {
    const gh = fakeGh({ 'release.json': release(), 'checksums.txt': checksums, flaky: '' });
    writeFileSync(
      join(gh, 'gh'),
      `#!/usr/bin/env bash\nd="$(dirname "$0")"\ncase "$*" in\n  *"/releases/tags/"*) if [[ -f $d/flaky ]]; then rm "$d/flaky"; ${first}; fi; cat "$d/release.json" ;;\n  "release download"*) cat "$d/checksums.txt" ;;\n  *) exit 2 ;;\nesac\n`,
    );
    return gh;
  };

  test('one bad answer from GitHub (a 502) does not end the run: it asks again and then passes', () => {
    const gh = flaky('echo "gh: Server Error (HTTP 502)" >&2; exit 1');
    const result = run(PUBLIC, ['v5.0.0'], { FY_RELEASE_WAIT_SECONDS: '60', FY_RELEASE_POLL_SECONDS: '0' }, gh, gh);
    expect(result.status).toBe(0);
    expect(result.text).toContain('asking again');
  });

  test('a 200 with BROKEN JSON once is asked again, never straight out', () => {
    const gh = flaky('echo "<html>oops</html>"; exit 0');
    const result = run(PUBLIC, ['v5.0.0'], { FY_RELEASE_WAIT_SECONDS: '60', FY_RELEASE_POLL_SECONDS: '0' }, gh, gh);
    expect(result.status).toBe(0);
    expect(result.text).toContain('asking again');
  });

  test('a 200 with BROKEN JSON for the whole bad window ends red', () => {
    const gh = fakeGh({ 'release.json': '<html>oops</html>' });
    const result = run(
      PUBLIC,
      ['v5.0.0'],
      { FY_RELEASE_WAIT_SECONDS: '600', FY_RELEASE_POLL_SECONDS: '0', FY_RELEASE_BAD_SECONDS: '0' },
      gh,
      gh,
    );
    expect(result.status).toBe(1);
    expect(result.text).toContain('not a release');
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

  test('the platforms the script requires are the ones .goreleaser.yaml builds', () => {
    const goreleaser = readFileSync(join(repository, '.goreleaser.yaml'), 'utf8');
    expect(goreleaser).toContain("name_template: 'fy_{{ .Os }}_{{ .Arch }}'");
    expect(goreleaser).toContain('formats: [tar.gz]');
    expect(goreleaser).toContain('formats: [deb, rpm]');
    expect(goreleaser).toMatch(/ignore:\n\s+- goos: darwin\n\s+goarch: amd64/u);
    const script = readFileSync(PUBLIC, 'utf8');
    expect(script).toContain('platform_archives=(fy_darwin_arm64.tar.gz fy_linux_amd64.tar.gz fy_linux_arm64.tar.gz)');
  });
});

describe('is the live app already a newer release', () => {
  const NEWER = join(repository, 'scripts/ci/pwa-live-is-newer-release.sh');
  const live = (...tags: string[]) => {
    const { directory } = repositoryWithMain();
    const sha = git(directory, 'rev-parse', 'HEAD');
    for (const name of tags) git(directory, 'tag', name);
    return { directory, sha };
  };
  const check = (tags: string[], tag: string) => {
    const { directory, sha } = live(...tags);
    return Bun.spawnSync(['bash', NEWER, sha, tag], {
      cwd: directory,
      env: { PATH: process.env.PATH ?? '', HOME: directory, FY_APP_MAJOR: '5' },
    });
  };

  test.each([
    ['a higher version of the same major on the live commit', ['v5.1.0'], 'v5.0.0', 0],
    ['a higher patch', ['v5.0.3'], 'v5.0.2', 0],
    ['a LOWER version live: an older release is live, this one is newer', ['v5.0.0'], 'v5.1.0', 1],
    ['the same version', ['v5.0.0'], 'v5.0.0', 1],
    ['a higher release candidate', ['v5.2.0-rc.1'], 'v5.0.0', 1],
    ['another major', ['v6.0.0'], 'v5.0.0', 1],
    ['no tag at all on the live commit', [], 'v5.0.0', 1],
    ['a tag run of another major', ['v5.1.0'], 'v4.9.9', 1],
  ])('%s', (_name, tags, tag, status) => {
    expect(check(tags, tag).exitCode).toBe(status);
  });
});

describe('the scripts hold their promises', () => {
  test('both are committed executable', () => {
    for (const path of [GATE, PUBLIC, join(repository, 'scripts/ci/pwa-live-is-newer-release.sh')])
      expect(Bun.spawnSync(['test', '-x', path]).exitCode).toBe(0);
  });
});

// B's install lines read the tag the build was cut from: the variable the workflow sets on a release build is the one packages/app/vite.config.ts reads.
describe('the app reads the release tag the workflow sets', () => {
  const setByWorkflow = (workflow: string): string[] => {
    const parsed = Bun.YAML.parse(workflow) as { jobs: { build: { steps: { env?: Record<string, string> }[] } } };
    return parsed.jobs.build.steps
      .flatMap(step => Object.keys(step.env ?? {}))
      .filter(name => name.includes('RELEASE_TAG'));
  };
  const readByVite = (vite: string): string[] =>
    [...vite.matchAll(/process\.env\.([A-Z_]*RELEASE_TAG)/gu)].map(match => match[1] ?? '');
  const workflow = readFileSync(join(repository, '.github/workflows/pwa-pages-v5.yaml'), 'utf8');
  const vite = readFileSync(join(repository, 'packages/app/vite.config.ts'), 'utf8');

  test('both name FY_RELEASE_TAG', () => {
    expect(setByWorkflow(workflow)).toEqual(['FY_RELEASE_TAG']);
    expect(readByVite(vite)).toContain('FY_RELEASE_TAG');
  });

  test('RED: a workflow that sets another name is not read by the app', () => {
    const renamed = workflow.replace('FY_RELEASE_TAG: ${{', 'FY_RELEASE_TAG_X: ${{');
    expect(setByWorkflow(renamed)).not.toEqual(readByVite(vite).filter(name => name === 'FY_RELEASE_TAG'));
  });

  test('the value is the tag on a release run and nothing on a preview push', () => {
    expect(workflow).toContain("FY_RELEASE_TAG: ${{ needs.gate.outputs.mode == 'release' && github.ref_name || '' }}");
  });
});
