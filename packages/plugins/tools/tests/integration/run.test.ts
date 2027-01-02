/**
 * Running a tool on a REAL kernel host: the real spawn guard (the `tool-programs` resolver allows only the program of the run in
 * flight), the real roots (the wrappers' folder), the real config writer, a fake `nix` on the path, and the Vault's own fakes
 * (an in-memory store, its masking and its child-environment handle). Every secret value is built at run time.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import toolsDaemon from '../../daemon/index.ts';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, launchHooks, vaultStandIn } from './stand-ins.ts';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };
/** Built at run time: no secret-looking literal sits in this file. */
const VALUE = `fake-${'q'.repeat(10)}-${Date.now().toString(36)}`;

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});
const projects = definePlugin({
  id: 'projects',
  title: 'Projects',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  provides: { projects: ProjectsPort },
});

let root: string;
let nixLog: string;
/** While this file exists the fake `nix` has not finished building. */
let nixGate: string;

const hosts: RunningHost[] = [];
const vault = new FakeVault();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-run-'));
  nixLog = join(root, 'nix.log');
  nixGate = join(root, 'nix.gate');
  const bin = join(root, 'bin');
  const out = join(root, 'store', 'abc-aws');
  await mkdir(bin, { recursive: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  // The fake tool: prints the variable it was given and its arguments, so the test sees what the CHILD had.
  await writeFile(
    join(out, 'bin', 'aws2'),
    '#!/bin/sh\necho "profile=$AWS_PROFILE args=$*"\necho "problem=$AWS_PROFILE" >&2\n[ -z "$FY_TERMINAL" ] || echo "typed in $FY_TERMINAL"\nexit 3\n',
  );
  await chmod(join(out, 'bin', 'aws2'), 0o755);
  await writeFile(
    join(bin, 'nix'),
    `#!/bin/sh\nif [ "$1" = build ] && [ "$2" = --offline ]; then for selected; do :; done; ln -sfn "$selected" "$4"; echo "$selected"; exit 0; fi\necho "$@" >> ${nixLog}\nwhile [ -e ${nixGate} ]; do sleep 0.05; done\necho ${out}\n`,
  );
  await chmod(join(bin, 'nix'), 0o755);

  launchHooks.current = undefined;
});

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await rm(root, { recursive: true, force: true });
});

async function boot(): Promise<RunningHost> {
  const home = join(root, 'home');
  await vault.put('WORK_PROFILE' as SecretName, VALUE);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            admission: Object.assign(new StandInAdmission(() => ownerStanding()), {
              judgeConfigWrite: () => 'apply' as const,
            }),
          },
        }),
      }),
      implementDaemon(projects, {
        build: () => ({
          provides: {
            projects: {
              list: async () => [PROJECT],
              ownershipOfFolder: async (folder: string) => ({
                project: [PROJECT].find(each => folder === each.path || folder.startsWith(`${each.path}/`)),
                commonDirectory: undefined,
              }),
            } as never,
          },
        }),
      }),
      vaultStandIn(vault, new Map([['WORK_PROFILE' as SecretName, VALUE]])),
      ferretsStandIn(PROJECT.path),
      asksStandIn(new StubAsksV2Store()),
      toolsDaemon,
    ],
    adapters: realAdapters(home, () => {}, {
      binary: 'fy',
      sealedEnv: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, HOME: root },
    }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

const request = (method: string, path: string, body?: unknown, query: [string, string][] = []): ApiRequest => ({
  method,
  path,
  query: queryFrom(query),
  headers: headersFrom({ 'x-fy-request-id': crypto.randomUUID() }),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

async function call(host: RunningHost, method: string, path: string, body?: unknown) {
  const response = await host.dispatch(request(method, path, body));
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

const awsPackage = (over = {}) => ({ manifest: manifest({ bin: 'aws2', ...over }), skill: skill() });

async function addAws(host: RunningHost, over: Record<string, unknown> = {}) {
  const added = await call(host, 'POST', '/v1/tools/installs', {
    project: 'ferretry',
    as: 'work',
    package: awsPackage(),
    secrets: { AWS_PROFILE: 'WORK_PROFILE', AWS_SSO_START_URL: 'WORK_PROFILE' },
    skipSignIn: true,
    ...over,
  });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
}

const run = async (host: RunningHost, over: Record<string, unknown> = {}) =>
  await call(host, 'POST', '/v1/tools/run', { tool: 'aws', argv: ['sts', 'whoami'], cwd: '/work/ferretry', ...over });

/** The first run that is not refused for a build still going: the build is ahead of the run, in the background. */
async function whenBuilt(host: RunningHost, over: Record<string, unknown> = {}) {
  for (let tries = 0; tries < 200; tries += 1) {
    const answer = await run(host, over);
    if (!String(answer.json.refused ?? '').includes('still building')) return answer;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('the build never finished');
}

describe('fy tool run on a real host', () => {
  test('the program is built from the pinned flake once, started with the slots as its own environment, and its output comes back masked with its own exit code', async () => {
    const host = await boot();
    await addAws(host);
    const first = await whenBuilt(host);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    // The child HAD the value (it printed it) and what came back does not.
    expect(first.json).toEqual({
      exitCode: 3,
      stdout: 'profile=[redacted:WORK_PROFILE] args=sts whoami\n',
      stderr: 'problem=[redacted:WORK_PROFILE]\n',
    });
    expect(JSON.stringify(first.json)).not.toContain(VALUE);
    const second = await run(host, { argv: ['s3', 'ls'] });
    expect(second.json.stdout).toContain('args=s3 ls');
    // One build, pinned by hash, never a search.
    const built = (await readFile(nixLog, 'utf8')).trim().split('\n');
    expect(built).toHaveLength(1);
    expect(built[0]).toMatch(/^build --out-link \S+\/agent-homes\/tools\/builds\/\S+\/out --print-out-paths /u);
    expect(built[0]).toContain('github:example/aws-login?narHash=sha256-');
    expect(built[0]).not.toContain('search');
  }, 60_000);

  test('a run typed in a terminal hands the program that terminal’s name, so a start in it is of whoever holds the terminal', async () => {
    const host = await boot();
    await addAws(host);
    expect((await whenBuilt(host)).json.stdout).not.toContain('typed in');
    const body = { tool: 'aws', argv: ['sts'], cwd: '/work/ferretry' };
    const typed = await host.dispatch(request('POST', '/v1/tools/run', body, [['terminal', 'its/f1/t1']]));
    expect(JSON.parse(typed.body as string).stdout).toContain('typed in its/f1/t1\n');
  }, 60_000);

  test('a secret the store no longer holds, a project without the tool, a folder in no project and a shell with secrets are each refused in a sentence and start nothing', async () => {
    const host = await boot();
    await addAws(host);
    await vault.remove('WORK_PROFILE' as SecretName);
    expect((await run(host)).json.refused).toContain('needs the secret WORK_PROFILE');
    expect((await run(host, { tool: 'ghost' })).json.refused).toContain('no tool ghost has been added');
    expect((await run(host, { cwd: '/elsewhere' })).json.refused).toContain('in no registered project');
    await vault.put('WORK_PROFILE' as SecretName, VALUE);
    const shell = {
      manifest: manifest({
        name: 'shelly',
        bin: 'bash',
        flake: { ref: 'github:example/sh', lock: manifest().flake.lock },
        secrets: [{ name: 'TOKEN_A', describe: 'a token', required: true }],
      }),
      skill: skill(),
    };
    await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'one',
      package: shell,
      secrets: { TOKEN_A: 'WORK_PROFILE' },
      skipSignIn: true,
    });
    expect((await run(host, { tool: 'shelly', argv: ['-c', 'env'] })).json.refused).toContain(
      'a shell or language runner',
    );
    // A body that is not a run is a 400, not a crash.
    expect((await call(host, 'POST', '/v1/tools/run', { tool: 'aws' })).status).toBe(400);
  }, 60_000);

  test('a slow build is started by the install, not the run: a run during it is refused at once and names the tool, and the next run after it finishes succeeds', async () => {
    await writeFile(nixGate, '');
    const host = await boot();
    await addAws(host);
    // Built AHEAD: nix was started by the add, before any run asked.
    for (let tries = 0; tries < 100 && !(await readFile(nixLog, 'utf8').catch(() => '')).includes('build'); tries += 1)
      await new Promise(resolve => setTimeout(resolve, 20));
    expect((await readFile(nixLog, 'utf8')).trim().split('\n')).toHaveLength(1);
    const during = await run(host);
    expect(during.status).toBe(200);
    expect(during.json.refused).toBe(
      'aws · work is still building (aws is built once, in the background): try again shortly',
    );
    // A second run is also refused and does not start a second build.
    expect((await run(host)).json.refused).toContain('still building');
    await rm(nixGate);
    const after = await whenBuilt(host);
    expect(after.json).toMatchObject({ exitCode: 3, stdout: expect.stringContaining('args=sts whoami') });
    expect((await readFile(nixLog, 'utf8')).trim().split('\n')).toHaveLength(1);
  }, 60_000);

  test('a flake with a package attribute is built with the hash before the #, and a daemon started again uses what it kept without building', async () => {
    const lines = async () => (await readFile(nixLog, 'utf8')).trim().split('\n');
    const builds = async () => (await lines()).filter(line => line.startsWith('build '));
    const host = await boot();
    await addAws(host, {
      package: awsPackage({ flake: { ref: 'github:NixOS/nixpkgs/0123abcd#awscli2', lock: manifest().flake.lock } }),
    });
    expect((await whenBuilt(host)).json.exitCode).toBe(3);
    const first = await builds();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/github:NixOS\/nixpkgs\/0123abcd\?narHash=sha256-[A-Za-z0-9%]+#awscli2$/u);
    await hosts.pop()?.stop();
    const again = await boot();
    // The first run after a restart finds the program there: nothing is built for it.
    expect((await run(again, { argv: ['s3', 'ls'] })).json.exitCode).toBe(3);
    expect((await lines()).some(line => line.startsWith('path-info '))).toBeTrue();
    expect(await builds()).toHaveLength(1);
  }, 60_000);

  test('a known print command is refused in a sentence before anything is opened or run', async () => {
    const host = await boot();
    await addAws(host, { package: awsPackage({ bin: 'aws' }) });
    const refused = (await run(host, { argv: ['configure', 'export-credentials', '--format', 'env'] })).json.refused;
    expect(refused).toContain('aws configure export-credentials');
    expect(refused).toContain('prints a credential');
  }, 60_000);

  test('a waiting sign-in refuses until it is skipped or done', async () => {
    const host = await boot();
    await addAws(host, { skipSignIn: false });
    expect((await run(host)).json.refused).toContain('waits for sign-in');
  }, 60_000);
});

describe('the wrappers a launch puts on a ferret’s path', () => {
  const parts = async (folder: string) => {
    const source = (launchHooks.current?.contributions(LaunchParts) ?? []) as readonly {
      item: { parts: (spec: unknown) => Promise<readonly any[]> };
    }[];
    return (
      await Promise.all(source.map(entry => entry.item.parts({ ferret: 'f1', harness: 'codex', folder })))
    ).flat();
  };

  test('one small file per installed tool, named after its program, first on the pane’s path; a removed tool’s file goes at the next launch', async () => {
    const host = await boot();
    await addAws(host);
    await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'one',
      package: {
        manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
        skill: skill(),
      },
    });
    const launched = await parts('/work/ferretry/src');
    const env = launched.find(part => part.kind === 'pane-env');
    expect(env).toMatchObject({ plugin: 'tools', env: {} });
    const folder = env.pathPrepend[0] as string;
    expect(folder.endsWith(`/tools/shims/${PROJECT.id}`)).toBe(true);
    expect((await readdir(folder)).toSorted()).toEqual(['aws2', 'jq']);
    expect(await readFile(join(folder, 'aws2'), 'utf8')).toBe('#!/bin/sh\nexec fy tool run aws -- "$@"\n');
    expect((await stat(join(folder, 'aws2'))).mode & 0o777).toBe(0o755);
    expect(launched.some(part => part.kind === 'instruction' && part.id === 'tools-wrappers')).toBe(true);
    expect(JSON.stringify(launched)).not.toContain(VALUE);

    await call(host, 'DELETE', '/v1/tools/installs/aws/work');
    await parts('/work/ferretry');
    expect(await readdir(folder)).toEqual(['jq']);
    // A folder in no project gets only the two shipped tool-making skills, with no installed-tool wrappers.
    expect(await parts('/elsewhere')).toMatchObject([
      { kind: 'skill', name: 'make-a-tool' },
      { kind: 'skill', name: 'pack-my-tools' },
    ]);
  }, 60_000);
});
