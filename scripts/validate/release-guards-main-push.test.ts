import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// release-guards.sh rule 3b: a merge into main deploys nothing. The version 4 hosted app and the hosted Worker are shared with 5.0, so
// what a push to main starts holds no Cloudflare secret, no environment and no wrangler, and every Pages deploy names a listed project.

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

const workflow = (on: string, body = '    steps:\n      - run: echo hi\n') =>
  `name: Extra\non:\n${on}\njobs:\n  go:\n    runs-on: ubuntu-latest\n${body}`;
const PUSH_REFUSED = 'may start only ci.yaml, release.yaml';
const NOTHING_STARTED = 'what a push to main starts';
const PROJECT_REFUSED = 'must name a literal Pages project';
const deploy = (flag: string) =>
  `    steps:\n      - run: |\n          wrangler pages deploy dist ${flag} --branch=x\n`;

describe.concurrent('a merge into main deploys nothing', () => {
  test('this checkout passes, with no version 4 Pages workflow and no push trigger on the relay deploy', async () => {
    expect(existsSync(join(repository, '.github/workflows/pwa-pages.yaml'))).toBe(false);
    expect(readFileSync(join(repository, '.github/workflows/relay-hosted.yaml'), 'utf8')).not.toMatch(/^ {2}push:/mu);
    expect(await gate(checkout())).toMatchObject({ status: 0 });
  });

  test.each([
    [
      'the version 4 Pages workflow put back',
      'pwa-pages.yaml',
      workflow('  push:\n    branches: [main]', `    environment: pwa-release\n${deploy('--project-name=ferretry')}`),
    ],
    [
      'a new workflow with a push to main and an environment',
      'extra.yaml',
      workflow('  push:\n    branches: [main]', '    environment: x\n    steps:\n      - run: echo hi\n'),
    ],
    [
      '`on: push`',
      'extra.yaml',
      'name: Extra\non: push\njobs:\n  go:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n',
    ],
    [
      '`on: [push]`',
      'extra.yaml',
      'name: Extra\non: [push]\njobs:\n  go:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n',
    ],
    ['a push with no filter', 'extra.yaml', workflow('  push:\n    paths: [x]')],
    ['a branch pattern that reaches main', 'extra.yaml', workflow("  push:\n    branches: ['m*in']")],
    ['a negated pattern', 'extra.yaml', workflow("  push:\n    branches: ['!main', '**']")],
    ['branches-ignore', 'extra.yaml', workflow('  push:\n    branches-ignore: [other]')],
    ['a push to main put back in relay-hosted.yaml', 'relay-hosted.yaml', null],
    ['a workflow_run after CI', 'extra.yaml', workflow('  workflow_run:\n    workflows: [CI]\n    branches: [main]')],
  ])('%s is refused', async (_name, file, text) => {
    const result = await refusal(
      checkout(p =>
        text === null
          ? edit(
              p(`.github/workflows/${file}`),
              'on:\n  workflow_dispatch:',
              'on:\n  push:\n    branches: [main]\n    paths:\n      - packages/plugins/connections/**\n  workflow_dispatch:',
            )
          : writeFileSync(p(`.github/workflows/${file}`), text),
      ),
      [PUSH_REFUSED],
    );
    expect(result.status).toBe(1);
  });

  test.each([
    ['tags only', "  push:\n    tags: ['v*']"],
    ['a list of exact branch names', '  push:\n    branches: [rebuild/preview, release-2]'],
  ])('a push on %s passes the rule', async (_name, on) => {
    const result = await gate(checkout(p => writeFileSync(p('.github/workflows/extra.yaml'), workflow(on))));
    expect(result.err).not.toContain(PUSH_REFUSED);
  });

  test('a *.yml workflow is refused', async () => {
    await refusal(
      checkout(p => writeFileSync(p('.github/workflows/extra.yml'), workflow('  workflow_dispatch:'))),
      ['holds a *.yml file'],
    );
  });

  test('a Cloudflare secret in the workflow-level env of ci.yaml is refused', async () => {
    await refusal(
      checkout(p =>
        edit(p('.github/workflows/ci.yaml'), /\nenv:\n/u, '\nenv:\n  X: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n'),
      ),
      [NOTHING_STARTED],
    );
  });

  test('a reusable workflow with an environment, called from ci.yaml, is refused', async () => {
    const result = await refusal(
      checkout(p => {
        edit(
          p('.github/workflows/ci.yaml'),
          /\njobs:\n/u,
          '\njobs:\n  callx:\n    uses: ./.github/workflows/extra-call.yaml\n',
        );
        writeFileSync(
          p('.github/workflows/extra-call.yaml'),
          workflow('  workflow_call:', '    environment: x\n    steps:\n      - run: echo hi\n'),
        );
      }),
      [`extra-call.yaml: ${NOTHING_STARTED}`],
    );
    expect(result.status).toBe(1);
  });

  test.each([
    ['`ferretry` itself, in the 5.0 workflow', '--project-name=ferretry'],
    ['a variable', '--project-name="${NAME}"'],
    ['`ferretry` after two spaces', '--project-name  ferretry'],
    ['no project at all', '--branch=y'],
  ])('a Pages deploy to %s is refused', async (_name, flag) => {
    await refusal(
      checkout(p => writeFileSync(p('.github/workflows/extra.yaml'), workflow('  workflow_dispatch:', deploy(flag)))),
      [PROJECT_REFUSED],
    );
  });

  test('the 5.0 workflow with its project changed to `ferretry` is refused', async () => {
    await refusal(
      checkout(p =>
        edit(p('.github/workflows/pwa-pages-v5.yaml'), '--project-name=ferretry-v5', '--project-name=ferretry'),
      ),
      [PROJECT_REFUSED],
    );
  });

  test('a deploy step without the flag, after setup commands and behind env, is refused', async () => {
    await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          workflow(
            '  workflow_dispatch:',
            '    steps:\n      - run: |\n          set -e\n          cd dist\n          env CI=1 "${RUNNER_TEMP}/bin/wrangler" pages deploy . --branch=x\n',
          ),
        ),
      ),
      [PROJECT_REFUSED],
    );
  });

  test('the version 4 project name in a project API path is refused', async () => {
    await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          workflow(
            '  workflow_dispatch:',
            '    steps:\n      - run: curl "https://api.example.test/accounts/1/pages/projects/ferretry/deployments"\n',
          ),
        ),
      ),
      [PROJECT_REFUSED],
    );
  });

  test('a deploy continued over lines with a listed project passes the rule', async () => {
    const result = await gate(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/extra.yaml'),
          workflow(
            '  workflow_dispatch:',
            '    steps:\n      - run: |\n          wrangler pages deploy dist \\\n            --project-name=ferretry-v5 --branch=x\n',
          ),
        ),
      ),
    );
    expect(result.err).not.toContain(PROJECT_REFUSED);
  });
});
