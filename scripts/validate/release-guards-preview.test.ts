import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The rolling preview's rules in scripts/validate/release-guards.sh (section 4e). Each test breaks one promise in a
// throwaway copy of the real workflows and scripts.
setDefaultTimeout(120_000);

const repository = join(import.meta.dir, '../..');
const rolling = '.github/workflows/rolling-preview.yaml';
const intAfter = '.github/workflows/int-after.yaml';
const previewScript = 'scripts/release/preview.sh';
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function checkout(mutate: (directory: string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-preview-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  mkdirSync(join(directory, 'scripts/release'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, previewScript), join(directory, previewScript));
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(directory);
  return directory;
}

function edit(directory: string, file: string, from: string, to: string): void {
  const path = join(directory, file);
  const before = readFileSync(path, 'utf8');
  const after = before.replaceAll(from, to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(path, after);
}

function gate(directory: string) {
  const result = Bun.spawnSync(['bash', join(repository, 'scripts/validate/release-guards.sh'), '--root', directory], {
    env: process.env,
  });
  return { status: result.exitCode, err: result.stderr.toString() };
}

function refused(mutate: (directory: string) => void, message: string): void {
  const result = gate(checkout(mutate));
  expect(result.status).toBe(1);
  expect(result.err).toContain(message);
}

describe('the rolling preview (rolling-preview.yaml, called by int-after.yaml)', () => {
  test('this checkout passes', () => {
    expect(gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a push, tag or schedule trigger is refused', () => {
    refused(
      directory =>
        edit(directory, rolling, 'on:\n  workflow_call:', 'on:\n  push:\n    tags: [v5-preview]\n  workflow_call:'),
      'may be triggered only by workflow_call, workflow_dispatch and pull_request',
    );
  });

  test('a second job that can write is refused', () => {
    refused(
      directory =>
        edit(
          directory,
          rolling,
          '    permissions:\n      contents: read\n    outputs:',
          '    permissions:\n      contents: write\n    outputs:',
        ),
      'only the publish job may write',
    );
  });

  test('a publish job that does not open with the branch and not-a-pull-request is refused', () => {
    refused(
      directory =>
        edit(
          directory,
          rolling,
          "github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name != 'pull_request' && inputs.publish",
          'inputs.publish',
        ),
      "the publish job's if must OPEN with",
    );
  });

  test('a secret or an environment in the workflow is refused', () => {
    refused(
      directory => edit(directory, rolling, 'GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.SOMETHING }}'),
      'the publish job uses no environment and no secret',
    );
  });

  test('naming the cask is refused', () => {
    refused(
      directory =>
        edit(
          directory,
          rolling,
          './scripts/release/preview.sh publish',
          'echo Casks/ && ./scripts/release/preview.sh publish',
        ),
      'names Casks/ or semantic-release',
    );
  });

  test('a preview.sh that pushes a tag, or does not keep the release a non-latest pre-release, is refused', () => {
    refused(
      directory =>
        edit(
          directory,
          previewScript,
          "PREVIEW_TAG='v5-preview'\n",
          "PREVIEW_TAG='v5-preview'\ngit push origin HEAD\n",
        ),
      'must not push or create a tag',
    );
    refused(
      directory => edit(directory, previewScript, '--prerelease --latest=false', '--prerelease'),
      'pre-release that is not latest',
    );
    refused(
      directory => edit(directory, previewScript, "PREVIEW_TAG='v5-preview'", "PREVIEW_TAG='v5.0.0'"),
      'must move the one tag v5-preview',
    );
  });

  test("int-after's preview job must need a green executed run, on the one branch", () => {
    refused(
      directory =>
        edit(
          directory,
          intAfter,
          " && needs.verdict.result == 'success' && github.ref == 'refs/heads/rebuild/5.0-after'",
          " && github.ref == 'refs/heads/rebuild/5.0-after'",
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
    refused(
      directory =>
        edit(
          directory,
          intAfter,
          " && github.ref == 'refs/heads/rebuild/5.0-after' }}\n    permissions:\n      contents: write",
          ' }}\n    permissions:\n      contents: write',
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
  });

  test('another int-after job that can write is refused', () => {
    refused(
      directory =>
        edit(
          directory,
          intAfter,
          '      contents: read\n      actions: read\n    steps:',
          '      contents: write\n      actions: read\n    steps:',
        ),
      'only the preview job may write',
    );
  });
});
