import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The model feed's rules in scripts/validate/release-guards.sh (section 4c). Each test breaks one promise in a throwaway
// copy of the real workflows.
setDefaultTimeout(120_000);

const repository = join(import.meta.dir, '../..');
const workflow = '.github/workflows/model-feed.yaml';
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function checkout(mutate: (file: string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-feed-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(join(directory, workflow));
  return directory;
}

function edit(file: string, from: string, to: string): void {
  const before = readFileSync(file, 'utf8');
  const after = before.replace(from, () => to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

function gate(directory: string) {
  const result = Bun.spawnSync(['bash', join(repository, 'scripts/validate/release-guards.sh'), '--root', directory], {
    env: process.env,
  });
  return { status: result.exitCode, err: result.stderr.toString() };
}

function refused(mutate: (file: string) => void, message: string): void {
  const result = gate(checkout(mutate));
  expect(result.status).toBe(1);
  expect(result.err).toContain(message);
}

describe('the model feed workflow (model-feed.yaml)', () => {
  test('this checkout passes', () => {
    expect(gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a schedule is refused: it would fire only from the default branch, so it would never run', () => {
    refused(
      file => edit(file, 'on:\n  push:\n', "on:\n  schedule:\n    - cron: '23 * * * *'\n  push:\n"),
      'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
    );
  });

  test('a push trigger on another branch is refused', () => {
    refused(
      file => edit(file, 'branches: [rebuild/5.0-after]', 'branches: [rebuild/5.0-after, main]'),
      'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
    );
  });

  test('a job that does not open with the branch, or adds a top-level OR, is refused', () => {
    const message = "must open its if with github.ref == 'refs/heads/rebuild/5.0-after'";
    refused(
      file => edit(file, "    if: github.ref == 'refs/heads/rebuild/5.0-after'\n    outputs:", '    outputs:'),
      message,
    );
    refused(
      file =>
        edit(
          file,
          "if: github.ref == 'refs/heads/rebuild/5.0-after' && needs.sign.outputs.deploy == 'true'",
          "if: github.ref == 'refs/heads/rebuild/5.0-after' || needs.sign.outputs.deploy == 'true'",
        ),
      message,
    );
  });

  test('the clock must wait on its own environment and hold no secret', () => {
    refused(
      file => edit(file, '      name: model-feed-clock\n', '      name: model-feed\n'),
      'only sign (model-feed), deploy (model-feed-deploy) and clock (model-feed-clock) may use an environment',
    );
    refused(
      file =>
        edit(
          file,
          '          GH_TOKEN: ${{ github.token }}\n          GH_REPO: ${{ github.repository }}\n          RUN_ID: ${{ github.run_id }}\n          REF_NAME',
          '          GH_TOKEN: ${{ secrets.SOME_PAT }}\n          GH_REPO: ${{ github.repository }}\n          RUN_ID: ${{ github.run_id }}\n          REF_NAME',
        ),
      'the clock job holds no secret',
    );
  });

  test('only the clock may write, and only actions', () => {
    refused(
      file =>
        edit(
          file,
          '    permissions:\n      actions: read\n      contents: read\n',
          '    permissions:\n      actions: write\n      contents: read\n',
        ),
      'only the clock may write',
    );
    refused(
      file =>
        edit(
          file,
          '    permissions:\n      actions: write\n      contents: read\n',
          '    permissions:\n      actions: write\n      contents: write\n',
        ),
      'only the clock may write',
    );
  });
});
