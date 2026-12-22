import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// The model feed's rules in scripts/validate/release-guards.sh (section 4c). Each test breaks one promise in a throwaway
// copy of the real workflows.
setDefaultTimeout(120_000);

const workflow = '.github/workflows/model-feed.yaml';
const keyWorkflow = '.github/workflows/model-feed-key.yaml';
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function checkout(mutate: (file: string) => void = () => {}, target: string = workflow): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-feed-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(join(directory, target));
  return directory;
}

function edit(file: string, from: string, to: string): void {
  const before = readFileSync(file, 'utf8');
  const after = before.replace(from, () => to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

async function refused(mutate: (file: string) => void, message: string, target: string = workflow): Promise<void> {
  const result = await refusal(checkout(mutate, target), [message]);
  expect(result.status).toBe(1);
  expect(result.err).toContain(message);
}

describe.concurrent('the model feed workflow (model-feed.yaml)', () => {
  test('this checkout passes', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a schedule is refused: it would fire only from the default branch, so it would never run', async () => {
    await refused(
      file => edit(file, 'on:\n  push:\n', "on:\n  schedule:\n    - cron: '23 * * * *'\n  push:\n"),
      'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
    );
  });

  test('a push trigger on another branch is refused', async () => {
    await refused(
      file => edit(file, 'branches: [rebuild/5.0-after]', 'branches: [rebuild/5.0-after, main]'),
      'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
    );
  });

  test('a job that does not open with the branch, or adds a top-level OR, is refused', async () => {
    const message = "must open its if with github.ref == 'refs/heads/rebuild/5.0-after'";
    await refused(
      file => edit(file, "    if: github.ref == 'refs/heads/rebuild/5.0-after'\n    outputs:", '    outputs:'),
      message,
    );
    await refused(
      file =>
        edit(
          file,
          "if: github.ref == 'refs/heads/rebuild/5.0-after' && needs.sign.outputs.deploy == 'true'",
          "if: github.ref == 'refs/heads/rebuild/5.0-after' || needs.sign.outputs.deploy == 'true'",
        ),
      message,
    );
  });

  test('the clock must wait on its own environment and hold no secret', async () => {
    await refused(
      file => edit(file, '      name: model-feed-clock\n', '      name: model-feed\n'),
      'only sign (model-feed), deploy (pwa-deploy-try) and clock (model-feed-clock) may use an environment',
    );
    await refused(
      file =>
        edit(
          file,
          '          GH_TOKEN: ${{ github.token }}\n          GH_REPO: ${{ github.repository }}\n          RUN_ID: ${{ github.run_id }}\n          REF_NAME',
          '          GH_TOKEN: ${{ secrets.SOME_PAT }}\n          GH_REPO: ${{ github.repository }}\n          RUN_ID: ${{ github.run_id }}\n          REF_NAME',
        ),
      'the clock job holds no secret',
    );
  });

  test('only the clock may write, and only actions', async () => {
    await refused(
      file =>
        edit(
          file,
          '    permissions:\n      actions: read\n      contents: read\n',
          '    permissions:\n      actions: write\n      contents: read\n',
        ),
      'only the clock may write',
    );
    await refused(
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

describe.concurrent('the model feed deploy job reuses the try environment and nothing wider', () => {
  test('a deploy that goes back to the old feed environment is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          '      name: pwa-deploy-try\n      deployment: false\n',
          `      name: ${['model-feed', 'deploy'].join('-')}\n`,
        ),
      'only sign (model-feed), deploy (pwa-deploy-try) and clock (model-feed-clock) may use an environment',
    );
  });

  test('a deploy that reads the repository-level token, or has a checkout, is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_PAGES_TRY_API_TOKEN }}',
          'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
        ),
      'the deploy job may read only secrets.CLOUDFLARE_PAGES_TRY_API_TOKEN and secrets.CLOUDFLARE_PAGES_TRY_ACCOUNT_ID',
    );
    await refused(
      file =>
        edit(
          file,
          '    steps:\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: model-feed-site-',
          '    steps:\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0\n        with:\n          name: model-feed-site-',
        ),
      'the deploy job holds the Cloudflare token and must have no checkout',
    );
  });
});

describe.concurrent('the one-time key workflow (model-feed-key.yaml)', () => {
  test('this checkout passes', async () => {
    expect(await gate(checkout(() => {}, keyWorkflow))).toMatchObject({ status: 0 });
  });

  test('a seal with a checkout is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          '    steps:\n      - name: Seal\n',
          '    steps:\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n      - name: Seal\n',
        ),
      'seal must have no checkout, no environment and no secret',
      keyWorkflow,
    );
  });

  test('a seal that reads a secret, or uses an environment, is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          '          TRANSPORT_CERT: ${{ inputs.transport_cert }}\n',
          '          TRANSPORT_CERT: ${{ inputs.transport_cert }}\n          LEAK: ${{ secrets.MODEL_FEED_SIGNING_KEY }}\n',
        ),
      'seal must have no checkout, no environment and no secret',
      keyWorkflow,
    );
    await refused(
      file =>
        edit(
          file,
          "inputs.mode == 'seal'\n    # id-token",
          "inputs.mode == 'seal'\n    environment: model-feed\n    # id-token",
        ),
      'seal must have no checkout, no environment and no secret',
      keyWorkflow,
    );
  });

  test("GitHub's public key taken from an input, or overridden inside seal, is refused", async () => {
    await refused(
      file =>
        edit(
          file,
          'GITHUB_SECRETS_PUBLIC_KEY: 7L2k7xpV0QZWDIIV7pIWSeGrRsigKYeeMfH5trUiTmA=',
          'GITHUB_SECRETS_PUBLIC_KEY: ${{ inputs.transport_cert }}',
        ),
      'GITHUB_SECRETS_KEY_ID and GITHUB_SECRETS_PUBLIC_KEY must be pinned literals at workflow level',
      keyWorkflow,
    );
    await refused(
      file =>
        edit(
          file,
          '          TRANSPORT_CERT: ${{ inputs.transport_cert }}\n',
          '          TRANSPORT_CERT: ${{ inputs.transport_cert }}\n          GITHUB_SECRETS_PUBLIC_KEY: ${{ inputs.expected }}\n',
        ),
      'never override GITHUB_SECRETS_*',
      keyWorkflow,
    );
  });

  test('a job that does not open with the ref and the dispatch guard, or a pull_request trigger, is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          "if: github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name == 'workflow_dispatch' && inputs.mode == 'seal'",
          "if: github.event_name == 'workflow_dispatch' && inputs.mode == 'seal'",
        ),
      "must open its if with github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name == 'workflow_dispatch'",
      keyWorkflow,
    );
    await refused(
      file => edit(file, 'on:\n  push:\n', 'on:\n  pull_request:\n  push:\n'),
      'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
      keyWorkflow,
    );
  });

  test('a verify that reads another secret, has a checkout, or hands the key step a write token is refused', async () => {
    const message = 'verify must use the model-feed environment, read only secrets.MODEL_FEED_SIGNING_KEY';
    await refused(
      file =>
        edit(
          file,
          '          KEYGEN_PUBLIC_KEY: ${{ steps.keygen.outputs.public }}\n        run: |\n          set -euo pipefail\n          if [[ -z ${MODEL_FEED_SIGNING_KEY}',
          '          KEYGEN_PUBLIC_KEY: ${{ steps.keygen.outputs.public }}\n          OTHER: ${{ secrets.RELEASE_TOKEN }}\n        run: |\n          set -euo pipefail\n          if [[ -z ${MODEL_FEED_SIGNING_KEY}',
        ),
      message,
      keyWorkflow,
    );
    await refused(
      file =>
        edit(
          file,
          '    steps:\n      # The public key is taken ONLY',
          '    steps:\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n      # The public key is taken ONLY',
        ),
      message,
      keyWorkflow,
    );
    await refused(
      file =>
        edit(
          file,
          '          KEYGEN_PUBLIC_KEY: ${{ steps.keygen.outputs.public }}\n        run: |\n          set -euo pipefail\n          if [[ -z ${MODEL_FEED_SIGNING_KEY}',
          '          KEYGEN_PUBLIC_KEY: ${{ steps.keygen.outputs.public }}\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          if [[ -z ${MODEL_FEED_SIGNING_KEY}',
        ),
      message,
      keyWorkflow,
    );
  });

  test('a verify that drops attestations: read (gh attestation verify needs it) is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          '      actions: read\n      attestations: read\n      contents: read\n',
          '      actions: read\n      contents: read\n',
        ),
      'hold only actions/attestations/contents read and pull-requests/statuses write',
      keyWorkflow,
    );
  });

  test('an expression interpolated into a script is refused', async () => {
    await refused(
      file =>
        edit(
          file,
          '          set -euo pipefail\n          umask 077\n',
          '          set -euo pipefail\n          echo "${{ inputs.transport_cert }}"\n          umask 077\n',
        ),
      'no run step may interpolate an expression into its script',
      keyWorkflow,
    );
  });
});
