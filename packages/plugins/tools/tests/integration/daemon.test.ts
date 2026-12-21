/**
 * Tools on a REAL kernel host (real config writer, real state folder, real roots) in a temporary home, with a stand-in for the
 * two plugins it asks (Gate for the caller's standing, Projects for the project list). The files it checks are the ones a person
 * would open: `config/tool-installs/<project>.yaml` and the skill folder under the plugin's state.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import toolsDaemon from '../../daemon/index.ts';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };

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

/** What Gate's judge says of the next config write: `apply` puts it into effect, `hold` keeps it for the owner. */
const verdict: { current: 'apply' | 'hold' } = { current: 'apply' };

const homes: string[] = [];
const hosts: RunningHost[] = [];
afterEach(async () => {
  verdict.current = 'apply';
  for (const host of hosts.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function boot(home: string): Promise<RunningHost> {
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            admission: Object.assign(new StandInAdmission(() => ownerStanding()), {
              judgeConfigWrite: () => verdict.current,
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
      vaultStandIn(new FakeVault(), new Map()),
      ferretsStandIn(PROJECT.path),
      asksStandIn(new StubAsksV2Store()),
      toolsDaemon,
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

const request = (method: string, path: string, body?: unknown, query: [string, string][] = []): ApiRequest => ({
  method,
  path,
  query: queryFrom(query),
  headers: headersFrom({}),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

async function call(host: RunningHost, method: string, path: string, body?: unknown, query: [string, string][] = []) {
  const response = await host.dispatch(request(method, path, body, query));
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

async function newHome(): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), 'fy-tools-'));
  homes.push(base);
  return join(base, 'home');
}

describe('a daemon with tools', () => {
  test('add stores the package and the install file; a second install reuses the package; use and remove go through the same file', async () => {
    const home = await newHome();
    const host = await boot(home);
    expect(host.plugins.get('tools')?.status).toBe('serving');

    const added = await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'personal',
      package: { manifest: manifest(), skill: skill() },
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    expect(added.json.install).toMatchObject({ label: 'aws · personal', default: true, signIn: 'needed' });

    // The files a person can open: the install file (pointers, never values) and the skill folder.
    const file = await readFile(join(home, 'config/tool-installs', `${PROJECT.id}.yaml`), 'utf8');
    expect(file).toContain('personal:');
    expect(file).toContain('${secret:AWS_PERSONAL_AWS_SSO_START_URL}');
    expect(await readFile(join(home, 'state/tools/skills/aws/SKILL.md'), 'utf8')).toContain('How to use it');
    expect(await readFile(join(home, 'state/tools/skills/aws/references/profiles.md'), 'utf8')).toBe('profiles\n');
    expect(JSON.parse(await readFile(join(home, 'state/tools/packages/aws/package.json'), 'utf8')).name).toBe('aws');

    const second = await call(host, 'POST', '/v1/tools/installs', {
      project: PROJECT.id,
      as: 'work',
      tool: 'aws',
      secrets: { AWS_PROFILE: 'WORK_PROFILE' },
    });
    expect(second.json).toMatchObject({ packageStored: false, install: { default: false } });
    expect(await readFile(join(home, 'config/tool-installs', `${PROJECT.id}.yaml`), 'utf8')).toContain(
      '${secret:WORK_PROFILE}',
    );

    const listed = await call(host, 'GET', '/v1/tools', undefined, [['project', 'ferretry']]);
    expect(listed.json.installs.map((row: { label: string }) => row.label)).toEqual(['aws · personal', 'aws · work']);
    expect((await call(host, 'GET', '/v1/tools/aws')).json.package).toMatchObject({
      name: 'aws',
      skillFiles: 2,
      installs: 2,
    });
    expect((await call(host, 'GET', '/v1/tools/sign-ins')).json.rows[0]).toMatchObject({
      kind: 'tool',
      name: 'aws · personal',
      state: 'needed',
    });

    expect((await call(host, 'POST', '/v1/tools/use', { tool: 'aws', install: 'work' })).status).toBe(200);
    expect(await readFile(join(home, 'config/tool-installs', `${PROJECT.id}.yaml`), 'utf8')).toMatch(/default: work/u);

    expect((await call(host, 'DELETE', '/v1/tools/installs/aws/personal')).json).toMatchObject({
      defaultNow: 'work',
      packageRemoved: false,
    });
    const last = await call(host, 'DELETE', '/v1/tools/installs/aws/work', undefined, [['project', 'ferretry']]);
    expect(last.json.packageRemoved).toBe(true);
    // Nothing of it is left: no install file, no package, no skill folder.
    expect(await readdir(join(home, 'config/tool-installs')).catch(() => [])).toEqual([]);
    expect(await readdir(join(home, 'state/tools/skills')).catch(() => [])).toEqual([]);
    expect(await readdir(join(home, 'state/tools/packages')).catch(() => [])).toEqual([]);
  }, 60_000);

  test('a different package folder for a tool already added is refused and changes nothing; the same one adds another install, across a restart', async () => {
    const home = await newHome();
    let host = await boot(home);
    await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'one',
      package: { manifest: manifest(), skill: skill() },
    });
    const smaller = await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'two',
      package: { manifest: manifest(), skill: [{ path: 'SKILL.md', content: 'smaller\n' }] },
    });
    expect(smaller.status).toBe(409);
    expect(smaller.json.message ?? smaller.json.error).toContain('already added with a different package');
    expect(await readFile(join(home, 'state/tools/skills/aws/references/profiles.md'), 'utf8')).toBe('profiles\n');
    await host.stop();
    host = await boot(home);
    const same = await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'two',
      package: { manifest: manifest(), skill: skill() },
    });
    expect(same.json).toMatchObject({ packageStored: false });
    expect((await call(host, 'GET', '/v1/tools')).json.installs).toHaveLength(2);
  }, 60_000);

  test('refusals come back as their sentence with their status, and a refused add leaves no package', async () => {
    const home = await newHome();
    const host = await boot(home);
    const missing = await call(host, 'POST', '/v1/tools/installs', {
      project: 'nope',
      as: 'x',
      package: { manifest: manifest(), skill: skill() },
    });
    expect(missing.status).toBe(404);
    expect(missing.json.message ?? missing.json.error).toContain('no project nope');
    expect((await call(host, 'POST', '/v1/tools/installs', { project: 'ferretry' })).status).toBe(400);
    expect((await call(host, 'GET', '/v1/tools/Not_A_Name')).status).toBe(400);
    expect((await call(host, 'GET', '/v1/tools/ghost')).status).toBe(404);
    await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'x',
      package: { manifest: manifest(), skill: skill() },
    });
    expect((await call(host, 'POST', '/v1/tools/installs', { project: 'ferretry', as: 'x', tool: 'aws' })).status).toBe(
      409,
    );
    expect(
      (await call(host, 'POST', '/v1/tools/installs', { project: 'ferretry', as: 'y', tool: 'ghost' })).status,
    ).toBe(404);
    // A body that is not JSON.
    const broken = await host.dispatch({ ...request('POST', '/v1/tools/use'), text: async () => '{ no' });
    expect(broken.status).toBe(400);
  }, 60_000);

  test('an install file edited by hand into something that does not check keeps the last good one in effect', async () => {
    const home = await newHome();
    const host = await boot(home);
    await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'one',
      package: { manifest: manifest(), skill: skill() },
    });
    const path = join(home, 'config/tool-installs', `${PROJECT.id}.yaml`);
    const before = await readFile(path, 'utf8');
    await Bun.write(path, before.replace('${secret:AWS_ONE_AWS_PROFILE}', 'a-raw-value-not-a-pointer'));
    await Bun.sleep(400);
    const row = (await call(host, 'GET', '/v1/tools')).json.installs[0];
    expect(row.secrets.every((secret: { reference: string }) => secret.reference.startsWith('${secret:'))).toBe(true);
  }, 60_000);

  test('a held add answers 202, its package waits for the owner, and no later add can drop it (the real writer, a real held file)', async () => {
    const home = await newHome();
    const host = await boot(home);
    verdict.current = 'hold';
    const held = await call(host, 'POST', '/v1/tools/installs', {
      project: 'ferretry',
      as: 'personal',
      package: { manifest: manifest(), skill: skill() },
    });
    expect(held.status, JSON.stringify(held.json)).toBe(202);
    expect(held.json).toMatchObject({ held: true, sentence: expect.stringContaining('waits for the owner') });
    verdict.current = 'apply';

    // Nothing is in effect, the package is stored and PENDING, and a by-name add of it is refused.
    const listed = (await call(host, 'GET', '/v1/tools')).json;
    expect(listed.installs).toEqual([]);
    expect(listed.packages).toMatchObject([{ name: 'aws', installs: 0, pending: true }]);
    const byName = await call(host, 'POST', '/v1/tools/installs', { project: 'ferretry', as: 'work', tool: 'aws' });
    expect(byName.status).toBe(409);
    expect(byName.json.message ?? byName.json.error).toContain('waits for the owner');

    // A second add to the project would be written to BOTH versions with the whole tools key and drop the held aws: refused.
    const jq = {
      manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
      skill: skill(),
    };
    const second = await call(host, 'POST', '/v1/tools/installs', { project: 'ferretry', as: 'one', package: jq });
    expect(second.status).toBe(409);
    expect(second.json.message ?? second.json.error).toContain('waits for the owner');
    const file = await readFile(join(home, 'config/tool-installs', `${PROJECT.id}.yaml`), 'utf8');
    expect(file).toContain('aws:');
    expect(file).not.toContain('jq:');
    expect(await readdir(join(home, 'state/tools/packages'))).toEqual(['aws']);
  }, 60_000);
});

describe('tool search on a daemon', () => {
  test('a search that does not check is a 400 before any network is touched, and the route is not mistaken for a tool name', async () => {
    const host = await boot(await newHome());
    const refused = await call(host, 'GET', '/v1/tools/search', undefined, [
      ['q', 'jq'],
      ['limit', '500'],
    ]);
    expect(refused.status).toBe(400);
    expect((await call(host, 'GET', '/v1/tools/search')).status).toBe(400);
  });
});
