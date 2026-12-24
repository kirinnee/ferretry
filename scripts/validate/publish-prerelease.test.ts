/**
 * `scripts/release/publish.sh` for a pre-release tag (vX.Y.Z-rc.N): the binaries carry the tag's version, the notes are the one
 * short page, and GoReleaser is told to skip its dirty-tree validation (the stamp is uncommitted). A stable tag is untouched.
 * The real publish.sh and bump.sh run in a scratch git repository; compile and GoReleaser are fakes that record what they saw.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

setDefaultTimeout(60_000);

const repository = join(import.meta.dir, '../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

const git = (directory: string, ...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd: directory });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
};

/** What the release stamps: VERSION and the two manifests all say the tag's version (a stable tag must equal them). */
function stamp(directory: string, version: string): void {
  for (const manifest of ['packages/cli/package.json', 'packages/core/kernel/package.json']) {
    mkdirSync(dirname(join(directory, manifest)), { recursive: true });
    writeFileSync(join(directory, manifest), `{\n  "name": "x",\n  "version": "${version}"\n}\n`);
  }
  writeFileSync(join(directory, 'VERSION'), `${version}\n`);
}

/** A committed checkout holding the real scripts, the three stamped files and the pre-release notes page. */
function checkout(): string {
  const directory = mkdtempSync(join(tmpdir(), 'publish-prerelease-'));
  scratch.push(directory);
  for (const file of [
    'scripts/release/publish.sh',
    'scripts/release/bump.sh',
    'scripts/release/is-held.sh',
    'docs/release-notes/prerelease.md',
  ]) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    cpSync(join(repository, file), join(directory, file));
  }
  // The fact is the fixture's own (never the committed one), so the one-line switch 4 -> 5 cannot turn a test red.
  writeFileSync(join(directory, 'scripts/release/everyone-major'), '4\n');
  stamp(directory, '4.1.0');
  writeFileSync(join(directory, 'Changelog.md'), '## [4.1.0](x) (2026-01-01)\n\nstable notes\n');
  writeFileSync(join(directory, 'Changelog.old.md'), '');
  // Fakes: compile records the version it saw stamped; goreleaser records its arguments and the notes file it was given.
  writeFileSync(
    join(directory, 'scripts/release/compile.sh'),
    '#!/usr/bin/env bash\ncp packages/cli/package.json compiled-saw-package.json\ncp VERSION compiled-saw-version\n',
  );
  mkdirSync(join(directory, 'bin'));
  writeFileSync(
    join(directory, 'bin/goreleaser'),
    '#!/usr/bin/env bash\necho "$*" > goreleaser.args\necho "${FY_RELEASE_HELD-unset}" > goreleaser.held\necho "${FY_RELEASE_SUPERSEDED-unset}" > goreleaser.superseded\necho "${GORELEASER_CURRENT_TAG-unset}" > goreleaser.tag\ncp IncrementalChangelog.md goreleaser.notes\n',
  );
  chmodSync(join(directory, 'scripts/release/compile.sh'), 0o755);
  chmodSync(join(directory, 'bin/goreleaser'), 0o755);
  git(directory, 'init', '-q', '-b', 'main', '.');
  git(directory, '-c', 'user.email=t@t.t', '-c', 'user.name=t', 'add', '-A');
  git(directory, '-c', 'user.email=t@t.t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  // A real (local) origin: publish.sh looks at origin/main and the tags once, just before GoReleaser.
  const origin = `${directory}-origin.git`;
  scratch.push(origin);
  git(directory, 'init', '-q', '--bare', '-b', 'main', origin);
  git(directory, 'remote', 'add', 'origin', origin);
  git(directory, 'push', '-q', 'origin', 'main');
  return directory;
}

function publish(directory: string, tag: string, extra: Record<string, string> = {}) {
  const result = Bun.spawnSync(['bash', join(directory, 'scripts/release/publish.sh')], {
    cwd: directory,
    env: {
      ...process.env,
      GITHUB_TOKEN: 'not-a-token',
      GITHUB_REF_NAME: tag,
      ...extra,
      PATH: `${join(directory, 'bin')}:${process.env.PATH ?? ''}`,
    },
  });
  return { status: result.exitCode, err: result.stderr.toString() };
}

const read = (directory: string, file: string) => readFileSync(join(directory, file), 'utf8');

describe('publish.sh', () => {
  test('a pre-release stamps the tag version before compiling, skips validation and sends the short page', () => {
    const directory = checkout();
    const result = publish(directory, 'v5.0.0-rc.1');
    expect(result.err).toBe('');
    expect(result.status).toBe(0);
    expect(read(directory, 'compiled-saw-version').trim()).toBe('5.0.0-rc.1');
    expect(JSON.parse(read(directory, 'compiled-saw-package.json')).version).toBe('5.0.0-rc.1');
    expect(read(directory, 'goreleaser.args')).toContain('--skip=validate');
    expect(read(directory, 'goreleaser.notes')).toBe(read(directory, 'docs/release-notes/prerelease.md'));
    expect(read(directory, 'goreleaser.notes')).not.toContain('stable notes');
  });

  test('a stable tag is not stamped, validates and sends its changelog section', () => {
    const directory = checkout();
    const result = publish(directory, 'v4.1.0');
    expect(result.status).toBe(0);
    expect(read(directory, 'compiled-saw-version').trim()).toBe('4.1.0');
    expect(read(directory, 'goreleaser.args')).not.toContain('--skip=validate');
    expect(read(directory, 'goreleaser.notes')).toContain('stable notes');
  });

  test('a 5.x release is held while the fact says 4: GoReleaser is told, and the job output says so', () => {
    const directory = checkout();
    const output = join(directory, 'github-output');
    stamp(directory, '5.0.0');
    const result = publish(directory, 'v5.0.0', { GITHUB_OUTPUT: output });
    expect(result.status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('true');
    expect(read(directory, 'github-output')).toBe('held=true\n');
  });

  test('a 4.x release is not held, and with the fact at 5 a 5.x goes everywhere', () => {
    const directory = checkout();
    const output = join(directory, 'github-output');
    expect(publish(directory, 'v4.1.0', { GITHUB_OUTPUT: output }).status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
    expect(read(directory, 'github-output')).toBe('held=false\n');
    writeFileSync(join(directory, 'scripts/release/everyone-major'), '5\n');
    stamp(directory, '5.0.0');
    expect(publish(directory, 'v5.0.0').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
    // after the switch a late 4.x repair is held: not latest, not the plain cask
    stamp(directory, '4.297.5');
    expect(publish(directory, 'v4.297.5').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('true');
  });

  test('a missing fact stops the release before GoReleaser runs', () => {
    const directory = checkout();
    rmSync(join(directory, 'scripts/release/everyone-major'));
    stamp(directory, '5.0.0');
    const result = publish(directory, 'v5.0.0');
    expect(result.status).not.toBe(0);
    expect(() => read(directory, 'goreleaser.args')).toThrow();
  });

  test('a stable tag that is not the stamped version is refused before the compile, naming both', () => {
    const directory = checkout();
    stamp(directory, '5.0.0');
    const result = publish(directory, 'v4.298.0');
    expect(result.status).not.toBe(0);
    expect(result.err).toContain('v4.298.0');
    expect(result.err).toContain('5.0.0');
    expect(() => read(directory, 'compiled-saw-version')).toThrow();
    expect(() => read(directory, 'goreleaser.args')).toThrow();
  });

  test('a stable tag that matches VERSION but not a manifest is refused too', () => {
    const directory = checkout();
    writeFileSync(join(directory, 'packages/cli/package.json'), '{\n  "name": "x",\n  "version": "4.0.9"\n}\n');
    const result = publish(directory, 'v4.1.0');
    expect(result.status).not.toBe(0);
    expect(result.err).toContain('packages/cli');
    expect(() => read(directory, 'goreleaser.args')).toThrow();
  });

  /** Tag the current commit and publish the tag to origin: a tag on main (it is on main's history), or a stray one on another branch. */
  const tagOnOrigin = (directory: string, tag: string, where: 'main' | 'stray') => {
    const id = ['-c', 'user.email=t@t.t', '-c', 'user.name=t'];
    if (where === 'stray') {
      git(directory, 'checkout', '-q', '-b', 'stray-' + tag);
      git(directory, ...id, 'commit', '-q', '--allow-empty', '-m', 'stray ' + tag);
    }
    git(directory, 'tag', tag);
    git(directory, 'push', '-q', 'origin', tag);
    if (where === 'stray') git(directory, 'checkout', '-q', 'main');
  };

  test('a release that a newer one on main has overtaken still publishes, and moves no shared channel', () => {
    const directory = checkout();
    stamp(directory, '5.0.0');
    tagOnOrigin(directory, 'v5.0.1', 'main');
    const output = join(directory, 'github-output');
    const result = publish(directory, 'v5.0.0', { GITHUB_OUTPUT: output });
    expect(result.status).toBe(0);
    expect(read(directory, 'goreleaser.args')).toContain('release');
    expect(read(directory, 'goreleaser.held').trim()).toBe('true');
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('true');
    expect(read(directory, 'github-output')).toBe('held=true\n');
    expect(read(directory, 'goreleaser.tag').trim()).toBe('v5.0.0');
  });

  test('the same overtaking with the fact at 5: held becomes true although v5.0.0 alone would go everywhere', () => {
    const directory = checkout();
    writeFileSync(join(directory, 'scripts/release/everyone-major'), '5\n');
    stamp(directory, '5.0.0');
    expect(publish(directory, 'v5.0.0').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('false');
    tagOnOrigin(directory, 'v5.0.1', 'main');
    expect(publish(directory, 'v5.0.0').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('true');
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('true');
  });

  test('a stray higher tag that is not on main changes nothing', () => {
    const directory = checkout();
    writeFileSync(join(directory, 'scripts/release/everyone-major'), '5\n');
    stamp(directory, '5.0.0');
    tagOnOrigin(directory, 'v5.99.0', 'stray');
    expect(publish(directory, 'v5.0.0').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('false');
  });

  test('a 4.x repair with 5.x on main is not overtaken: it still writes ferretry@4', () => {
    const directory = checkout();
    tagOnOrigin(directory, 'v5.0.0', 'main');
    stamp(directory, '4.297.5');
    expect(publish(directory, 'v4.297.5').status).toBe(0);
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('false');
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
  });

  test('the newest release run again publishes as normal', () => {
    const directory = checkout();
    writeFileSync(join(directory, 'scripts/release/everyone-major'), '5\n');
    stamp(directory, '5.0.1');
    tagOnOrigin(directory, 'v5.0.0', 'main');
    tagOnOrigin(directory, 'v5.0.1', 'main');
    expect(publish(directory, 'v5.0.1').status).toBe(0);
    expect(read(directory, 'goreleaser.held').trim()).toBe('false');
    expect(read(directory, 'goreleaser.superseded').trim()).toBe('false');
  });

  test('a git command that fails stops the release before GoReleaser', () => {
    const directory = checkout();
    stamp(directory, '5.0.0');
    git(directory, 'remote', 'set-url', 'origin', join(directory, 'no-such-origin.git'));
    const result = publish(directory, 'v5.0.0');
    expect(result.status).not.toBe(0);
    expect(() => read(directory, 'goreleaser.args')).toThrow();
  });

  test('a missing origin/main stops the release before GoReleaser', () => {
    const directory = checkout();
    stamp(directory, '5.0.0');
    Bun.spawnSync(['git', 'update-ref', '-d', 'refs/heads/main'], { cwd: `${directory}-origin.git` });
    const result = publish(directory, 'v5.0.0');
    expect(result.status).not.toBe(0);
    expect(() => read(directory, 'goreleaser.args')).toThrow();
  });

  test('a page for the exact version stands before the changelog section; a release without one is unchanged', () => {
    const directory = checkout();
    mkdirSync(join(directory, 'docs/release-notes'), { recursive: true });
    writeFileSync(join(directory, 'docs/release-notes/4.1.0.md'), 'READ THIS FIRST\n');
    expect(publish(directory, 'v4.1.0').status).toBe(0);
    const notes = read(directory, 'goreleaser.notes');
    expect(notes.startsWith('READ THIS FIRST\n')).toBe(true);
    expect(notes.indexOf('READ THIS FIRST')).toBeLessThan(notes.indexOf('stable notes'));
    const plain = checkout();
    expect(publish(plain, 'v4.1.0').status).toBe(0);
    expect(read(plain, 'goreleaser.notes')).not.toContain('READ THIS FIRST');
  });

  test('the pre-release notes page says how to install', () => {
    const notes = readFileSync(join(repository, 'docs/release-notes/prerelease.md'), 'utf8');
    expect(notes).toContain('releases/download/TAG/install.sh');
    expect(notes).toContain('VERSION=TAG');
  });
});
