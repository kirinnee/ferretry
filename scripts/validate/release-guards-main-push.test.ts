import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// release-guards.sh rule 3b: a merge into main deploys nothing. Version 4 keeps ferretry.pages.dev and shares the hosted Worker, so no
// workflow a push to main starts may read a Cloudflare secret, use an environment or run wrangler, and none names the Pages project `ferretry`.

setDefaultTimeout(120_000);

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-main-push-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(file => join(directory, file));
  return directory;
}

function edit(file: string, from: string | RegExp, to: string): void {
  const before = readFileSync(file, 'utf8');
  const after = before.replace(from, to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

const pushWorkflow = (extra: string, push = 'push:\n    branches: [main]') =>
  `name: Extra\non:\n  ${push}\njobs:\n  go:\n    runs-on: ubuntu-latest\n${extra}`;

describe.concurrent('a merge into main deploys nothing', () => {
  test('this checkout passes, has no version 4 Pages workflow and no push trigger on the relay deploy', async () => {
    expect(existsSync(join(repository, '.github/workflows/pwa-pages.yaml'))).toBe(false);
    expect(readFileSync(join(repository, '.github/workflows/relay-hosted.yaml'), 'utf8')).not.toMatch(/^ {2}push:/mu);
    expect(await gate(checkout())).toMatchObject({ status: 0 });
  });

  test('the version 4 Pages workflow put back is refused (a push to main deploys with a Cloudflare secret and an environment)', async () => {
    const result = await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/pwa-pages.yaml'),
          pushWorkflow(
            '    environment: pwa-release\n    steps:\n      - run: wrangler pages deploy x --project-name=ferretry\n        env:\n          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n',
          ),
        ),
      ),
      ['pwa-pages.yaml: a push to main starts this workflow'],
    );
    expect(result.status).toBe(1);
  });

  test('the push trigger put back in the relay deploy is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/relay-hosted.yaml'),
          'on:\n  workflow_dispatch:',
          'on:\n  push:\n    branches: [main]\n    paths:\n      - packages/plugins/connections/**\n  workflow_dispatch:',
        ),
      ),
      ['relay-hosted.yaml: a push to main starts this workflow'],
    );
    expect(result.status).toBe(1);
  });

  test('a new workflow with a push to main and an environment is refused', async () => {
    const result = await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          pushWorkflow(
            "    if: github.ref == 'refs/heads/main'\n    environment: anything\n    steps:\n      - run: echo hi\n",
          ),
        ),
      ),
      ['extra.yaml: a push to main starts this workflow'],
    );
    expect(result.status).toBe(1);
  });

  test.each([
    ['a branch glob that matches main', "push:\n    branches: ['**']"],
    ['no branch filter at all', 'push:\n    paths: [x]'],
  ])('%s still counts as a push to main', async (_name, push) => {
    await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          pushWorkflow('    steps:\n      - run: npx wrangler deploy\n', push),
        ),
      ),
      ['extra.yaml: a push to main starts this workflow'],
    );
  });

  test.each([
    ['tags only', "push:\n    tags: ['v*']"],
    ['another branch', 'push:\n    branches: [rebuild/preview]'],
    ['main ignored', 'push:\n    branches-ignore: [main]'],
  ])('a wrangler workflow on a push that cannot be main passes the rule (%s)', async (_name, push) => {
    const result = await gate(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          pushWorkflow('    steps:\n      - run: npx wrangler deploy\n', push),
        ),
      ),
    );
    expect(result.err).not.toContain('a push to main starts this workflow');
  });

  test('a deploy to the Pages project `ferretry` in the 5.0 workflow is refused, `ferretry-v5` is not', async () => {
    const result = await refusal(
      checkout(p =>
        edit(p('.github/workflows/pwa-pages-v5.yaml'), '--project-name=ferretry-v5', '--project-name=ferretry'),
      ),
      ['pwa-pages-v5.yaml: names the Cloudflare Pages project `ferretry`'],
    );
    expect(result.status).toBe(1);
  });
});
