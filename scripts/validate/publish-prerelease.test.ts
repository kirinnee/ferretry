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

/** A committed checkout holding the real scripts, the three stamped files and the pre-release notes page. */
function checkout(): string {
  const directory = mkdtempSync(join(tmpdir(), 'publish-prerelease-'));
  scratch.push(directory);
  for (const file of ['scripts/release/publish.sh', 'scripts/release/bump.sh', 'docs/release-notes/prerelease.md']) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    cpSync(join(repository, file), join(directory, file));
  }
  for (const manifest of ['packages/cli/package.json', 'packages/core/kernel/package.json']) {
    mkdirSync(dirname(join(directory, manifest)), { recursive: true });
    writeFileSync(join(directory, manifest), '{\n  "name": "x",\n  "version": "5.0.0"\n}\n');
  }
  writeFileSync(join(directory, 'VERSION'), '5.0.0\n');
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
    '#!/usr/bin/env bash\necho "$*" > goreleaser.args\ncp IncrementalChangelog.md goreleaser.notes\n',
  );
  chmodSync(join(directory, 'scripts/release/compile.sh'), 0o755);
  chmodSync(join(directory, 'bin/goreleaser'), 0o755);
  git(directory, 'init', '-q', '.');
  git(directory, '-c', 'user.email=t@t.t', '-c', 'user.name=t', 'add', '-A');
  git(directory, '-c', 'user.email=t@t.t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  return directory;
}

function publish(directory: string, tag: string) {
  const result = Bun.spawnSync(['bash', join(directory, 'scripts/release/publish.sh')], {
    cwd: directory,
    env: {
      ...process.env,
      GITHUB_TOKEN: 'not-a-token',
      GITHUB_REF_NAME: tag,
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
    expect(read(directory, 'compiled-saw-version').trim()).toBe('5.0.0');
    expect(read(directory, 'goreleaser.args')).not.toContain('--skip=validate');
    expect(read(directory, 'goreleaser.notes')).toContain('stable notes');
  });

  test('the pre-release notes page says how to install', () => {
    const notes = readFileSync(join(repository, 'docs/release-notes/prerelease.md'), 'utf8');
    expect(notes).toContain('releases/download/TAG/install.sh');
    expect(notes).toContain('VERSION=TAG');
  });
});
