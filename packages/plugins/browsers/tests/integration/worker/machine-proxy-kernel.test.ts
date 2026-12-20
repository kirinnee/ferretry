import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AdmissionPort, GatePort } from '@ferretry/core-gate/contract';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { VaultPort } from '@ferretry/core-vault/contract';
import {
  FakeInputHolds,
  FakeOutputGuard,
  FakeRedaction,
  FakeVault,
  fakeChildEnvironmentValues,
} from '@ferretry/core-vault/contract/testing';
import {
  type ChildEnvironment,
  ChildEnvironmentPort,
  InputHoldsPort,
  OutputGuardPort,
  RedactionPort,
  type ApiRequest,
  headersFrom,
  queryFrom,
  type ChildHandle,
} from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProxiesPort, type ProxiesApi } from '@ferretry/plugin-proxies/contract';
import { fakeProxies, fakeProxy } from '@ferretry/plugin-proxies/contract/testing';
import { RemotesPort, type RemoteOpenOptions, type RemoteProcess } from '@ferretry/plugin-remotes/contract';
import daemon from '../../../daemon/index.ts';
import { processWorkers } from '../../support/process-workers.ts';

/**
 * A serving Proxies provider bound by the REAL kernel host. The kernel hands every `uses.proxies.current()` lookup a new live
 * wrapper of the one provider, so a caller that compares two lookups by reference sees two different "providers".
 */
const plugin = (id: string, provides: Record<string, never>, core: boolean) =>
  definePlugin({ id, title: id, version: '5.0.0', api: 5, core, kinds: [], provides });

const roots: string[] = [];
const hosts: RunningHost[] = [];
const children: ChildHandle[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const child of children.splice(0)) {
    child.kill('SIGTERM');
    await child.exited;
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function world(decision: { valid: boolean }) {
  const root = await mkdtemp(`${tmpdir()}/fy-machine-proxy-`);
  roots.push(root);
  const home = `${root}/home`;
  await mkdir(`${home}/config`, { recursive: true });
  await writeFile(
    `${home}/home.json`,
    JSON.stringify({ format: 1, createdBy: 'machine-proxy-test', createdAt: '2026-12-20T00:00:00.000Z' }),
  );
  // Synthetic owner-accepted record: a profile newly placed on a worker is a loosening, held at first boot otherwise.
  const text = 'identities:\n  agent:\n    machine: worker\n';
  await mkdir(`${home}/state/kernel/accepted-config`, { recursive: true });
  await writeFile(`${home}/config/browsers.yaml`, text);
  await writeFile(
    `${home}/state/kernel/accepted-config/browsers.yaml.json`,
    JSON.stringify({ format: 1, etag: createHash('sha256').update(text).digest('hex'), text, plugin: 'browsers' }),
  );
  const far = processWorkers(new URL('./fixtures/fake-worker.mjs', import.meta.url));
  const launches: { proxy: unknown }[] = [];
  const proxy = fakeProxy('home', 'http://proxy.test:8080');
  const api: ProxiesApi = {
    ...fakeProxies([proxy], { via: 'home' }),
    workerProxy: async () => ({ proxy, onDown: 'stop', valid: () => decision.valid }),
    onWorkerProxyChange: () => () => undefined,
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder: home });
  const gate = new FakeGate();
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(plugin('gate', { gate: GatePort, admission: AdmissionPort } as never, true), {
        build: () => ({ provides: { gate, admission: new StandInAdmission(() => ownerStanding()) } }) as never,
      }),
      implementDaemon(
        plugin(
          'vault',
          {
            vault: VaultPort,
            outputGuard: OutputGuardPort,
            inputHolds: InputHoldsPort,
            redaction: RedactionPort,
            childEnvironments: ChildEnvironmentPort,
          } as never,
          true,
        ),
        {
          build: () =>
            ({
              provides: {
                vault: new FakeVault(),
                outputGuard: new FakeOutputGuard(),
                inputHolds: new FakeInputHolds(),
                redaction: new FakeRedaction(new Map()),
                childEnvironments: {
                  open: (env: ChildEnvironment) => fakeChildEnvironmentValues(env),
                  searchPathOf: () => undefined,
                },
              },
            }) as never,
        },
      ),
      implementDaemon(plugin('ferrets', { ferrets: FerretsPort } as never, true), {
        build: () => ({ provides: { ferrets } }) as never,
      }),
      implementDaemon(plugin('proxies', { proxies: ProxiesPort } as never, false), {
        build: () => ({ provides: { proxies: api } }) as never,
      }),
      implementDaemon(plugin('remotes', { remotes: RemotesPort } as never, false), {
        build: () =>
          ({
            provides: {
              remotes: {
                state: () => 'online',
                open: async (_machine: string, _kind: string, text: string, options?: RemoteOpenOptions) => {
                  // The transport's own admission: a launch whose decision is no longer valid never leaves.
                  if (options?.valid?.() === false) return { ok: false as const, sentence: 'The proxy changed.' };
                  launches.push(JSON.parse(text));
                  const child = far.start(['ready'], { PATH: process.env.PATH ?? '' });
                  children.push(child);
                  const remote: RemoteProcess = {
                    output: child.stdout,
                    write: value => child.write(value),
                    close: () => child.kill('SIGTERM'),
                    ended: child.exited.then(code => ({ code, sentence: 'the fixture ended' })),
                  };
                  options?.started?.(remote);
                  return { ok: true as const, process: remote };
                },
              },
            },
          }) as never,
      }),
      daemon,
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  const start = async () => {
    const request: ApiRequest = {
      method: 'POST',
      path: '/v1/ferrets/f1/browser',
      query: queryFrom([]),
      headers: headersFrom({ 'x-fy-request-id': crypto.randomUUID() }),
      arrival: testArrival(owner()),
      text: async () => JSON.stringify({ action: 'start' }),
    };
    return await outcome.host.dispatch(request);
  };
  return { start, launches };
}

test('a serving provider lets an inherited worker launch through while its decision is unchanged', async () => {
  // Arrange
  const { start, launches } = await world({ valid: true });
  // Act
  const started = await start();
  // Assert
  expect(started.status, started.body).toBe(200);
  expect(launches[0]?.proxy).toMatchObject({ url: 'http://proxy.test:8080', onDown: 'stop' });
}, 30_000);

test('the same inherited launch is refused once its decision is invalidated', async () => {
  // Arrange
  const { start, launches } = await world({ valid: false });
  // Act
  const started = await start();
  // Assert
  expect(started.status).not.toBe(200);
  expect(launches).toHaveLength(0);
}, 30_000);
