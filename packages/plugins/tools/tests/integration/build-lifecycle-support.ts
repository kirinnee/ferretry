/** Real host/config/state/GC roots, with only Nix and its channel doubled. */
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { z } from 'zod';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { LaunchParts, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { fenced, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { AdmissionPort, cap } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { headersFrom, jsonResponse, queryFrom, type ApiRequest } from '@ferretry/kernel/contract';
import { bootHost, realAdapters } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon, route } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { RegistryParts, type RegistryPartProvider } from '@ferretry/plugin-registry/contract';
import toolsDaemon from '../../daemon/index.ts';
import { ID_A, PROJECTS, LOCK, manifest, skill } from '../unit/support.ts';
import { approval, part, target } from '../unit/bundle-support.ts';
import { asksStandIn, ferretsStandIn, launchHooks, vaultStandIn } from './stand-ins.ts';

export const PIN = 'c'.repeat(40);
const NEW_LOCK = `sha256-${'B'.repeat(43)}=`;
const RELEASE = 'https://releases.nixos.org/nixos/unstable/nixos-27.05pre1143916.23bf3288d87f/';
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
  title: 'Registry fixture',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  hooks: { offers: [{ hook: RegistryParts }] },
  actions: {
    routes: [
      route('POST /v1/build-bundle-test', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: { skip: 'test caller' },
        guard: { none: 'fake bundle data' },
        naturallyIdempotent: 'the fixture supplies each operation',
      }),
    ],
  },
});

export async function until(check: () => Promise<boolean>) {
  for (let tries = 0; tries < 1000; tries++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error('The expected host state did not arrive');
}
/** A path removed between the listing and the read is gone, which is what the callers wait for. */
const unlessGone = async <Value>(read: Promise<Value>, gone: Value): Promise<Value> => {
  try {
    return await read;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return gone;
    throw error;
  }
};
export async function links(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await unlessGone(readdir(folder, { withFileTypes: true }), [])) {
    const at = join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await unlessGone<string | undefined>(readlink(at), undefined);
      if (target !== undefined) found.push(target);
    } else if (entry.isDirectory()) found.push(...(await links(at)));
  }
  return found;
}
export async function lifecycleFixture() {
  const root = await mkdtemp(join(tmpdir(), 'fy-build-settled-'));
  const home = join(root, 'home');
  let release!: () => void;
  const heldBuild = new Promise<void>(resolve => {
    release = resolve;
  });
  let started = false;
  let newerKept = false;
  let action: (provider: RegistryPartProvider) => Promise<unknown> = async () => ({});
  const adapters = realAdapters(home, () => {}, { binary: 'fy' });
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters: {
      ...adapters,
      fetch: {
        request: async input => {
          const address = String(input);
          if (address === 'https://channels.nixos.org/nixos-unstable/git-revision')
            return new Response(null, { status: 302, headers: { location: `${RELEASE}git-revision` } });
          if (address === `${RELEASE}git-revision`) return new Response(PIN);
          return new Response(brotliCompressSync(Buffer.from(JSON.stringify({ packages: { aws: { version: '2' } } }))));
        },
      },
      spawn: {
        ...adapters.spawn,
        run: async (program, args, options) => {
          if (program !== 'nix') return await adapters.spawn.run(program, args, options);
          let stdout = '';
          let exitCode = 0;
          const last = args.at(-1)!;
          const newer = args.join(' ').includes(PIN);
          if (args[0] === 'path-info')
            exitCode = await stat(last).then(
              () => 0,
              () => 1,
            );
          else if (args.includes('prefetch')) stdout = JSON.stringify({ hash: NEW_LOCK });
          else if (args[0] === 'eval') stdout = newer ? '2' : '1';
          else if (args[0] === 'build') {
            let out = last;
            if (args[1] !== '--offline') {
              if (newer) {
                started = true;
                await heldBuild;
              }
              out = join(root, 'store', newer ? 'new-aws' : 'old-aws');
              await mkdir(join(out, 'bin'), { recursive: true });
              await writeFile(join(out, 'bin/aws'), '#!/bin/sh\necho aws\n', { mode: 0o755 });
            }
            const index = args.indexOf('--out-link');
            if (index >= 0) {
              const link = args[index + 1]!;
              await mkdir(dirname(link), { recursive: true });
              await rm(link, { force: true });
              await symlink(out, link);
              if (out.endsWith('new-aws')) newerKept = true;
            }
            stdout = `${out}\n`;
          }
          return { exitCode, stdout, stderr: '', signal: null };
        },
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
            'POST /v1/build-bundle-test': async () => {
              const provider = hooks.provider(RegistryParts, 'tool');
              if (provider === 'unavailable') throw new Error('No bundle provider');
              try {
                return jsonResponse(await action(provider));
              } catch (error) {
                return jsonResponse({ error: error instanceof Error ? error.message : 'failed' }, 409);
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
  if (outcome.kind !== 'running') {
    await rm(root, { recursive: true, force: true });
    throw new Error(outcome.sentence);
  }
  const host = outcome.host;
  const sources = (launchHooks.current?.contributions(LaunchParts) ?? []) as readonly { item: LaunchPartSource }[];
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    query: [string, string][] = [],
  ): Promise<{ status: number; json: unknown }> => {
    const request: ApiRequest = {
      method,
      path,
      query: queryFrom(query),
      headers: headersFrom({ 'x-fy-request-id': crypto.randomUUID() }),
      arrival: testArrival(owner()),
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    };
    const response = await host.dispatch(request);
    return {
      status: response.status,
      json: response.body === undefined || response.body === '' ? undefined : JSON.parse(response.body),
    };
  };
  const use = async (work: typeof action) => {
    action = work;
    return await call('POST', '/v1/build-bundle-test');
  };
  const pkg = manifest({ secrets: [], setup: { kind: 'none' }, flake: { ref: 'nixpkgs#aws', lock: LOCK } });
  const source = part({ tools: [{ manifest: pkg, skill: skill(), as: 'work' }] });
  const records = async () =>
    JSON.parse(await readFile(join(home, 'state/tools/builds.json'), 'utf8')) as {
      builds: { ref: string; out: string }[];
    };
  return {
    root,
    home,
    host,
    call,
    use,
    source,
    pkg,
    parts: async () =>
      (
        await Promise.all(
          sources.map(({ item }) => item.parts({ ...sampleLaunchSpec('codex'), folder: fenced(PROJECTS[0]!.path) })),
        )
      ).flat(),
    records,
    release,
    started: () => started,
    /** The newer build has its root: before this, 'nothing is kept' is only 'nothing is kept YET'. */
    newerKept: () => newerKept,
    install: async (bundle: boolean) => {
      if (bundle) {
        let state: Parameters<RegistryPartProvider['prepareRemove']>[0]['state'] = null;
        const preview = await use(async provider => {
          const prepared = await provider.prepare({ part: source, target, previous: undefined });
          return prepared.view;
        });
        if (preview.status !== 200) throw new Error(JSON.stringify(preview.json));
        await until(async () => {
          const applied = await use(
            async provider =>
              await (await provider.prepare({ part: source, target, previous: undefined })).apply(approval),
          );
          if (applied.status === 200) {
            state = z.json().parse(applied.json);
            return true;
          }
          if (!JSON.stringify(applied.json).includes('building')) throw new Error(JSON.stringify(applied.json));
          return false;
        });
        return { part: source, target, state };
      }
      const added = await call('POST', '/v1/tools/installs', {
        project: 'ferretry',
        as: 'work',
        package: { manifest: pkg, skill: skill() },
      });
      if (added.status !== 200) throw new Error(JSON.stringify(added.json));
      await until(async () =>
        (await records().catch(() => ({ builds: [] }))).builds.some(item => !item.ref.includes(PIN)),
      );
      return undefined;
    },
    projectPath: join(home, 'config/tool-installs', `${ID_A}.yaml`),
    dispose: async () => {
      release();
      await host.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}
