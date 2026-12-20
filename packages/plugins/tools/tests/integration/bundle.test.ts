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

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'fy-bundle-'));
  homes.push(home);
  let act: (provider: RegistryPartProvider) => Promise<unknown> = async () => ({});
  const adapters = realAdapters(home, () => {}, { binary: 'fy' });
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters: {
      ...adapters,
      spawn: {
        ...adapters.spawn,
        run: async () => ({ exitCode: 0, stdout: '/nix/store/aaaaaaaa-tools\n', stderr: '' }),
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
      implementDaemon(projects, { build: () => ({ provides: { projects: { list: async () => PROJECTS } as never } }) }),
      implementDaemon(registry, {
        build: ({ hooks }) => ({
          routes: {
            'POST /v1/bundle-test': async () => {
              const provider = hooks.provider(RegistryParts, 'tool');
              if (provider === 'unavailable') throw new Error('The tools provider did not register');
              return jsonResponse(await act(provider));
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
  return {
    home,
    host,
    call: async (work: typeof act) => {
      act = work;
      return await host.dispatch(request('POST', '/v1/bundle-test'));
    },
    list: async () => await host.dispatch(request('GET', '/v1/tools')),
  };
}

describe('tool bundles on a real host', () => {
  test('the registry hook reviews every file, starts all pinned builds, then one ordinary tools file holds both installs', async () => {
    const subject = await fixture();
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
    let state: Awaited<ReturnType<RegistryPreparedPart['apply']>>;
    const installed = await subject.call(async () => {
      state = await prepared.apply(approval);
      return state;
    });
    expect(installed.status).toBe(200);
    const file = await readFile(join(subject.home, 'config', 'tool-installs', `${ID_A}.yaml`), 'utf8');
    expect(file).toContain('aws:');
    expect(file).toContain('cloud:');
    expect(file).toContain('${secret:WORK_START}');
    expect(await readFile(join(subject.home, 'state', 'tools', 'skills', 'aws', 'SKILL.md'), 'utf8')).toBe(
      skill()[0]!.content,
    );
    expect(JSON.parse((await subject.list()).body).installs).toHaveLength(2);
    // Simulate a crash AFTER the tools file was written but BEFORE the registry recorded the receipt: retry is done.
    expect(
      (
        await subject.call(async provider => {
          const retry = await provider.prepare({ part: part(), target, previous: undefined });
          return await retry.apply(approval);
        })
      ).status,
    ).toBe(200);
    // An interrupted removal is likewise finished by repeating it with the retained receipt.
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect(
        (
          await subject.call(async provider => {
            const removal = await provider.prepareRemove({ part: part(), target, state: state! });
            await removal.apply();
            return {};
          })
        ).status,
      ).toBe(200);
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
    expect(
      (
        await subject.call(async () => {
          await prepared.apply(approval);
          await prepared.rollback(); // The registry's record write failed in this same caller request.
          return {};
        })
      ).status,
    ).toBe(200);
    expect(JSON.parse((await subject.list()).body).installs).toEqual([]);
  });
});
