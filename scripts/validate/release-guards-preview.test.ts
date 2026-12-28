import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// The rolling preview's rules in scripts/validate/release-guards.sh (section 4e). Each test breaks one promise in a
// throwaway copy of the real workflows and scripts.
setDefaultTimeout(120_000);

const rolling = '.github/workflows/rolling-preview.yaml';
const app = '.github/workflows/pwa-pages-v5.yaml';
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

async function refused(mutate: (directory: string) => void, message: string): Promise<void> {
  const result = await refusal(checkout(mutate), [message]);
  expect(result.status).toBe(1);
  expect(result.err).toContain(message);
}

describe.concurrent('the rolling preview (rolling-preview.yaml, called by int-after.yaml)', () => {
  test('this checkout passes', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a push, tag or schedule trigger is refused', async () => {
    await refused(
      directory =>
        edit(directory, rolling, 'on:\n  workflow_call:', 'on:\n  push:\n    tags: [v5-preview]\n  workflow_call:'),
      'may be triggered only by workflow_call, workflow_dispatch and pull_request',
    );
  });

  test('a job that can write, or reads a secret, is refused: this workflow builds and publishes nothing', async () => {
    const message = `${rolling}: no job may write, use an environment or read a secret`;
    const rights = '    permissions:\n      contents: read\n    outputs:';
    await refused(directory => edit(directory, rolling, rights, rights.replace('read', 'write')), message);
    await refused(directory => edit(directory, rolling, rights, `    environment: pwa-deploy-v5\n${rights}`), message);
    await refused(
      directory => edit(directory, rolling, 'INPUT_SHA: ${{ inputs.sha }}', 'INPUT_SHA: ${{ secrets.SOMETHING }}'),
      message,
    );
  });

  test('the app and the public build move together: found before the deploy, public only after it', async () => {
    const message = 'publish-build must be the one writer';
    const needs = 'needs: [gate, public-build, verify, deploy]';
    for (const [from, to] of [
      // Published beside the deploy, after a failed one, or whatever a red deploy step said.
      [needs, 'needs: [gate, public-build, verify]'],
      [`${needs}\n    if: `, `${needs}\n    if: ${"github.ref == 'refs/heads/rebuild/preview' && always() && "}`],
      ['    name: Deploy PWA\n', '    name: Deploy PWA\n    continue-on-error: true\n'],
      // An app deployed without its build.
      [
        'needs: [gate, build, sign, project, verify, public-build, wait-release]',
        'needs: [gate, build, sign, project, verify, wait-release]',
      ],
      // More rights than it needs, a secret, an environment, another artifact.
      ['      contents: write\n', '      contents: write\n      actions: write\n'],
      ['BUILD_SHA: ${{ needs.public-build.outputs.sha }}', 'BUILD_SHA: ${{ secrets.SOMETHING }}'],
      [`${needs}\n`, `${needs}\n    environment: pwa-deploy-v5\n`],
      ['artifact-ids: ${{ needs.public-build.outputs.checked }}', 'name: public-build-1'],
      ['checked: ${{ steps.checked.outputs.artifact-id }}', 'checked: ${{ steps.find.outputs.artifact }}'],
    ] as const)
      await refused(directory => edit(directory, app, from, to), message);
  });

  test('the build download is cut at two minutes and tried once more, never left to hang', async () => {
    const message = 'token job publish-build has an unreviewed execution surface';
    // The limit, the hand-over to the second try, and the check that makes the job red when both fail.
    await refused(directory => edit(directory, app, '        timeout-minutes: 2\n', ''), message);
    await refused(directory => edit(directory, app, '        continue-on-error: true\n', ''), message);
    // Half a build that the action called a success must not go on to the publish: the job judges it, not the action.
    await refused(
      directory =>
        edit(
          directory,
          app,
          '          ./scripts/release/preview.sh check preview-out "${BUILD_SHA}" "${BUILD_RUN}" || {',
          '          true || {',
        ),
      message,
    );
    await refused(
      directory => edit(directory, app, "steps.whole.outcome != 'success'", "steps.download.outcome != 'success'"),
      message,
    );
  });

  test('without a build it publishes only the release that is live now', async () => {
    const skipped = "needs.public-build.result == 'skipped' && needs.verify.outputs.serves == github.sha";
    for (const to of ["needs.public-build.result == 'skipped'", 'needs.verify.outputs.serves == github.sha'])
      await refused(
        directory => edit(directory, app, skipped, to),
        'publish-build only with its build or for a release',
      );
  });

  test('any other edit of the writer is refused until it is reviewed and pinned again', async () => {
    const message = 'token job publish-build has an unreviewed execution surface';
    await refused(
      directory =>
        edit(
          directory,
          app,
          '      # Safe to repeat: at the same commit',
          '      - run: ./scripts/anything.sh\n      # Safe to repeat: at the same commit',
        ),
      message,
    );
    // Without the look at the live app a late re-run would put an older build beside a newer app.
    await refused(
      directory => edit(directory, app, './scripts/release/preview.sh live "${GITHUB_SHA}" || exit 1', 'true'),
      message,
    );
  });

  test('another job of the app workflow that can write is refused', async () => {
    await refused(
      directory =>
        edit(
          directory,
          app,
          '      contents: read\n      deployments: write\n',
          '      contents: write\n      deployments: write\n',
        ),
      'may only read contents, but for its publish-build job',
    );
  });

  test('naming the cask is refused', async () => {
    await refused(
      directory =>
        edit(
          directory,
          rolling,
          './scripts/release/preview.sh assemble',
          'echo Casks/ && ./scripts/release/preview.sh assemble',
        ),
      'names Casks/ or semantic-release',
    );
  });

  test('a preview.sh that creates or moves a ref itself is refused', async () => {
    await refused(
      directory =>
        edit(
          directory,
          previewScript,
          "PREVIEW_TAG='v5-preview'\n",
          "PREVIEW_TAG='v5-preview'\ngh api -X PATCH repos/o/r/git/refs/tags/v5-preview\n",
        ),
      'must not create or move a ref',
    );
  });

  test('a preview.sh that pushes a tag, or does not keep the release a non-latest pre-release, is refused', async () => {
    await refused(
      directory =>
        edit(
          directory,
          previewScript,
          "PREVIEW_TAG='v5-preview'\n",
          "PREVIEW_TAG='v5-preview'\ngit push origin HEAD\n",
        ),
      'must not push or create a tag',
    );
    await refused(
      directory => edit(directory, previewScript, '--prerelease --latest=false', '--prerelease'),
      'pre-release that is not latest',
    );
    await refused(
      directory => edit(directory, previewScript, "PREVIEW_TAG='v5-preview'", "PREVIEW_TAG='v5.0.0'"),
      'must name only the tag v5-preview',
    );
  });

  test("int-after's preview job must need a green executed run, on the one branch", async () => {
    await refused(
      directory =>
        edit(
          directory,
          intAfter,
          " && needs.verdict.result == 'success' && needs.guard.result == 'success' && github.ref == 'refs/heads/rebuild/5.0-after'",
          " && needs.guard.result == 'success' && github.ref == 'refs/heads/rebuild/5.0-after'",
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
    await refused(
      directory =>
        edit(
          directory,
          intAfter,
          " && github.ref == 'refs/heads/rebuild/5.0-after' }}\n    permissions:\n      contents: read",
          ' }}\n    permissions:\n      contents: read',
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
  });

  test("int-after's preview job takes a train proof only with the gate sealed and the integration jobs skipped", async () => {
    await refused(
      directory =>
        edit(
          directory,
          intAfter,
          "needs.gate.outputs.proved == 'true' && needs.int.result == 'skipped'",
          "needs.gate.outputs.proved == 'true'",
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
    await refused(
      directory => edit(directory, intAfter, "always() && needs.gate.result == 'success' && ", 'always() && '),
      'the preview job must call rolling-preview.yaml only on',
    );
    await refused(
      directory =>
        edit(
          directory,
          intAfter,
          "(needs.gate.outputs.run == 'true' && needs.int.result == 'success')",
          "(needs.gate.outputs.run == 'true')",
        ),
      'the preview job must call rolling-preview.yaml only on',
    );
  });

  test("int-after's preview job must wait for a green Guard too, and be the gated call", async () => {
    await refused(
      directory => edit(directory, intAfter, " && needs.guard.result == 'success'", ''),
      'after int, verdict AND guard succeeded',
    );
    await refused(
      directory => edit(directory, intAfter, 'needs: [gate, int, verdict, guard]', 'needs: [gate, int, verdict]'),
      'after int, verdict AND guard succeeded',
    );
  });

  test('another int-after job that can write is refused', async () => {
    await refused(
      directory =>
        edit(
          directory,
          intAfter,
          '      contents: read\n      actions: read\n    steps:',
          '      contents: write\n      actions: read\n    steps:',
        ),
      `${intAfter}: no job may write`,
    );
  });
});
