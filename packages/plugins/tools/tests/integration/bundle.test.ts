/** The real hook, config writer and package/skill store. Nix itself and the registry caller are stand-ins. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { AdmissionPort, cap } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { headersFrom, jsonResponse, queryFrom, type ApiRequest } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon, route } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import {
  RegistryParts,
  type RegistryPartProvider,
  type RegistryPreparedPart,
} from '@ferretry/plugin-registry/contract';
import toolsDaemon from '../../daemon/index.ts';
import { ID_A, PROJECTS, skill } from '../unit/support.ts';
import { approval, part, target } from '../unit/bundle-support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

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
const registry = definePlugin({
  id: 'registry',
  title: 'Registry caller stand-in',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  hooks: { offers: [{ hook: RegistryParts }] },
  actions: {
    routes: [
      route('POST /v1/bundle-test', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'test caller only' },
        guard: { none: 'fake bundle data only' },
        naturallyIdempotent: 'each test supplies its operation',
      }),
    ],
  },
});

const homes: string[] = [];
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function fixture(existingHome?: string) {
  const home = existingHome ?? (await mkdtemp(join(tmpdir(), 'fy-bundle-')));
  if (existingHome === undefined) homes.push(home);
  let act: (provider: RegistryPartProvider) => Promise<unknown> = async () => ({});
  const adapters = realAdapters(home, () => {}, { binary: 'fy' });
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters: {
      ...adapters,
      spawn: {
        ...adapters.spawn,
        run: async () => ({ exitCode: 0, signal: null, stdout: '/nix/store/aaaaaaaa-tools\n', stderr: '' }),
      },
    },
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
              list: async () => PROJECTS,
              ownershipOfFolder: async (folder: string) => ({
                project: PROJECTS.find(each => folder === each.path || folder.startsWith(`${each.path}/`)),
                commonDirectory: undefined,
              }),
            } as never,
          },
        }),
      }),
      implementDaemon(registry, {
        build: ({ hooks }) => ({
          routes: {
            'POST /v1/bundle-test': async () => {
              const provider = hooks.provider(RegistryParts, 'tool');
              if (provider === 'unavailable') throw new Error('The tools provider did not register');
              try {
                return jsonResponse(await act(provider));
              } catch (error) {
                return jsonResponse({ error: error instanceof Error ? error.message : 'test operation failed' }, 409);
              }
            },
          },
        }),
      }),
      vaultStandIn(new FakeVault(), new Map()),
      ferretsStandIn(PROJECTS[0]!.path),
      asksStandIn(new StubAsksV2Store()),
      toolsDaemon,
    ],
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  const host = outcome.host;
  hosts.push(host);
  const request = (method: string, path: string): ApiRequest => ({
    method,
    path,
    query: queryFrom([]),
    headers: headersFrom({}),
    arrival: testArrival(owner()),
    text: async () => '',
  });
  const call = async (work: typeof act) => {
    act = work;
    return await host.dispatch(request('POST', '/v1/bundle-test'));
  };
  return {
    home,
    host,
    call,
    applyBuilt: async (prepared: RegistryPreparedPart, after?: () => Promise<void>) => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const response = await call(async () => {
          try {
            const state = await prepared.apply(approval);
            await after?.();
            return { state };
          } catch (error) {
            if (error instanceof Error && error.message.includes('building')) return { waiting: true };
            throw error;
          }
        });
        if (response.status !== 200) throw new Error(response.body);
        const answer = JSON.parse(response.body);
        if (answer.waiting !== true) return answer.state as Awaited<ReturnType<RegistryPreparedPart['apply']>>;
        await Bun.sleep(10);
      }
      throw new Error('The fake pinned tool builds did not finish');
    },
    list: async () => await host.dispatch(request('GET', '/v1/tools')),
  };
}

async function restart(subject: Awaited<ReturnType<typeof fixture>>) {
  const index = hosts.indexOf(subject.host);
  if (index >= 0) hosts.splice(index, 1);
  await subject.host.stop();
  return await fixture(subject.home);
}

describe('tool bundles on a real host', () => {
  test('the registry hook reviews every file, starts all pinned builds, then one ordinary tools file holds both installs', async () => {
    let subject = await fixture();
    let prepared!: RegistryPreparedPart;
    const preview = await subject.call(async provider => {
      prepared = await provider.prepare({ part: part(), target, previous: undefined });
      return prepared.view;
    });
    expect(preview.status).toBe(200);
    expect(JSON.parse(preview.body).review).toHaveLength(8);
    expect(JSON.parse((await subject.list()).body).installs).toEqual([]);
    const building = await subject.call(async () => {
      try {
        await prepared.apply(approval);
        return { built: true };
      } catch (error) {
        return { waiting: error instanceof Error && error.message.includes('building') };
      }
    });
    expect(building.status).toBe(200);
    const state = await subject.applyBuilt(prepared);
    const file = await readFile(join(subject.home, 'config', 'tool-installs', `${ID_A}.yaml`), 'utf8');
    expect(file).toContain('aws:');
    expect(file).toContain('cloud:');
    expect(file).toContain('${secret:WORK_START}');
    expect(await readFile(join(subject.home, 'state', 'tools', 'skills', 'aws', 'SKILL.md'), 'utf8')).toBe(
      skill()[0]!.content,
    );
    expect(JSON.parse((await subject.list()).body).installs).toHaveLength(2);
    // Simulate a crash AFTER the tools file was written but BEFORE the registry recorded the receipt: retry is done.
    subject = await restart(subject);
    expect(
      (
        await subject.call(async provider => {
          const retry = await provider.prepare({ part: part(), target, previous: undefined });
          return await retry.apply(approval);
        })
      ).status,
    ).toBe(200);
    expect(await readFile(join(subject.home, 'config', 'tool-installs', `${ID_A}.yaml`), 'utf8')).toBe(file);
    // An interrupted removal is likewise finished by repeating it with the retained receipt.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        (
          await subject.call(async provider => {
            const removal = await provider.prepareRemove({ part: part(), target, state: state! });
            await removal.apply();
            return {};
          })
        ).status,
      ).toBe(200);
      if (attempt === 0) subject = await restart(subject);
    }
    expect(JSON.parse((await subject.list()).body).installs).toEqual([]);
  });

  test('a registry persistence failure rolls back through the real project writer', async () => {
    const subject = await fixture();
    let prepared!: RegistryPreparedPart;
    await subject.call(async provider => {
      prepared = await provider.prepare({ part: part(), target, previous: undefined });
      try {
        await prepared.apply(approval);
      } catch {
        /* All builds start before the install. */
      }
      return {};
    });
    await subject.applyBuilt(prepared, async () => await prepared.rollback());
    expect(JSON.parse((await subject.list()).body).installs).toEqual([]);
  });
});
