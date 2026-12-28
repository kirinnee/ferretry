/**
 * `fy tool need` on a REAL kernel host: a ferret (on its own credential) raises one ask on the owner's agenda, the owner allows it
 * with an answer that reaches Tools before Asks marks it answered, the install lands through `fy tool add`'s own path, and the
 * ferret can run the tool at once. The agenda is the contract's stub store (the real authority rules); everything else is real.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import toolsDaemon from '../../daemon/index.ts';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };
const OTHER = { id: '22222222-2222-4222-8222-222222222222', name: 'office', path: '/work/office' };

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
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await rm(root, { recursive: true, force: true });
});

async function boot(store: StubAsksV2Store) {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-need-'));
  const home = join(root, 'home');
  // A fake `nix` that "builds" a tool whose program prints its arguments: the tool is usable the moment it is installed.
  const bin = join(root, 'bin');
  const out = join(root, 'store', 'abc-aws');
  await mkdir(bin, { recursive: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  await writeFile(join(out, 'bin', 'aws'), '#!/bin/sh\necho "ran $*"\n');
  await chmod(join(out, 'bin', 'aws'), 0o755);
  await writeFile(
    join(bin, 'nix'),
    `#!/bin/sh\nif [ "$1" = build ] && [ "$2" = --offline ]; then for selected; do :; done; ln -sfn "$selected" "$4"; echo "$selected"; exit 0; fi\necho ${out}\n`,
  );
  await chmod(join(bin, 'nix'), 0o755);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            // A call with the header is the ferret on its own credential; any other call is the owner at the machine.
            admission: Object.assign(
              new StandInAdmission(request =>
                request.headers.get('x-test-caller') === 'ferret' ? ferretStanding(ferretId('f1')) : ownerStanding(),
              ),
              { judgeConfigWrite: () => 'apply' as const },
            ),
          },
        }),
      }),
      implementDaemon(projects, {
        build: () => ({
          provides: {
            projects: {
              list: async () => [PROJECT, OTHER],
              ownershipOfFolder: async (folder: string) => ({
                project: [PROJECT, OTHER].find(each => folder === each.path || folder.startsWith(`${each.path}/`)),
                commonDirectory: undefined,
              }),
            } as never,
          },
        }),
      }),
      vaultStandIn(new FakeVault(), new Map()),
      ferretsStandIn(PROJECT.path),
      asksStandIn(store),
      toolsDaemon,
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy', sealedEnv: { PATH: `${bin}:/usr/bin:/bin`, HOME: root } }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return { host: outcome.host, home };
}

const request = (method: string, path: string, caller: 'ferret' | 'owner', body?: unknown): ApiRequest => ({
  method,
  path,
  query: queryFrom([]),
  headers: headersFrom({ 'x-test-caller': caller, 'x-fy-request-id': crypto.randomUUID() }),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

async function call(host: RunningHost, method: string, path: string, caller: 'ferret' | 'owner', body?: unknown) {
  const response = await host.dispatch(request(method, path, caller, body));
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

/** The package is on the machine because another project installed it: a package nothing installs is not kept. */
async function addElsewhere(host: RunningHost) {
  const added = await call(host, 'POST', '/v1/tools/installs', 'owner', {
    project: 'office',
    as: 'work',
    package: { manifest: manifest({ bin: 'aws', secrets: [], setup: { kind: 'none' } }), skill: skill() },
    skipSignIn: true,
  });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
}

const need = async (host: RunningHost, over: Record<string, unknown> = {}) =>
  await call(host, 'POST', '/v1/tools/need', 'ferret', { tool: 'aws', why: 'list the buckets', ...over });

const ownerAnswers = async (store: StubAsksV2Store, ask: string, effect: 'approve' | 'reject') =>
  await store.view('agenda').answer(ask as never, { effect }, { requestId: crypto.randomUUID(), by: 'host' });

describe('a ferret asks for a tool on a real host', () => {
  test('one ask names the tool, the reason, the ferret and the project; a repeat is that ask; allowing installs it and the ferret runs it at once', async () => {
    const store = new StubAsksV2Store();
    const { host, home } = await boot(store);
    await addElsewhere(host);

    const first = await need(host);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    expect(first.json).toMatchObject({ repeat: false });
    const ask = first.json.ask as string;
    const shown = await store.view('agenda').show(ask as never);
    expect(shown).toMatchObject({
      type: 'permission',
      state: 'open',
      about: { kind: 'ferret', ref: 'f1' },
      from: 'f1',
      raisedBy: 'daemon',
    });
    expect(shown?.title).toContain('F1 wants the tool aws');
    expect(shown?.why).toContain('list the buckets');
    // Asking installs nothing.
    expect((await call(host, 'GET', '/v1/tools', 'owner')).json.installs.map((row: any) => row.project.name)).toEqual([
      'office',
    ]);

    // The Tools page lists it by names only, and no longer once it is answered.
    const waiting = await call(host, 'GET', '/v1/tools/needs', 'owner');
    expect(waiting.json, JSON.stringify(waiting.json)).toEqual({
      needs: [
        {
          ask,
          tool: 'aws',
          project: { id: PROJECT.id, name: PROJECT.name },
          ferret: 'f1',
          at: expect.any(String),
        },
      ],
    });
    // A repeat while the ask is open is the same ask, never a second.
    expect((await need(host, { why: 'still need it' })).json).toEqual({ ask, repeat: true });
    // (The one notice about the new rules of a tool may stand beside it.)
    expect([...store.asks].filter(([, each]) => each.full.type !== 'notice').map(([id]) => id)).toEqual([ask]);

    await ownerAnswers(store, ask, 'approve');
    expect((await store.view('agenda').show(ask as never))?.state).toBe('answered');
    expect((await call(host, 'GET', '/v1/tools/needs', 'owner')).json).toEqual({ needs: [] });
    const file = await readFile(join(home, 'config/tool-installs', `${PROJECT.id}.yaml`), 'utf8');
    expect(file).toContain('aws:');
    expect((await call(host, 'GET', '/v1/tools', 'owner')).json.installs.map((row: any) => row.label)).toEqual([
      'aws · aws',
      'aws · work',
    ]);

    // After it is allowed the tool is usable at once through `fy tool run` (as the owner here: the real work-folder fence of a ferret is run.test.ts's concern), and asking again says it is installed.
    expect((await need(host)).json).toMatchObject({ installed: true, tool: 'aws' });
    let ran: any;
    for (let tries = 0; tries < 100; tries += 1) {
      ran = await call(host, 'POST', '/v1/tools/run', 'owner', {
        tool: 'aws',
        argv: ['sts', 'whoami'],
        cwd: PROJECT.path,
      });
      if (!String(ran.json.refused ?? '').includes('still building')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(ran.json, JSON.stringify(ran.json)).toMatchObject({ exitCode: 0, stdout: 'ran sts whoami\n' });
  }, 60_000);

  test('a changed first-install offer refuses Approve and keeps the ask open', async () => {
    const store = new StubAsksV2Store();
    const { host, home } = await boot(store);
    await addElsewhere(host);
    const ask = (await need(host)).json.ask as string;
    const shown = await store.view('agenda').show(ask as never);
    for (const fact of [manifest().flake.ref, manifest().flake.lock, 'skill']) expect(shown?.why).toContain(fact);
    const packageFile = join(home, 'state/tools/packages/aws/package.json');
    const before = JSON.parse(await readFile(packageFile, 'utf8'));
    await writeFile(
      packageFile,
      JSON.stringify({ ...before, flake: { ...before.flake, ref: 'github:example/changed' } }),
    );
    await expect(ownerAnswers(store, ask, 'approve')).rejects.toThrow('This changed since you looked');
    expect((await store.view('agenda').show(ask as never))?.state).toBe('open');
    expect((await call(host, 'GET', '/v1/tools', 'owner')).json.installs).toHaveLength(1);
  }, 30_000);

  test('Reject installs nothing, and a later need after that is a new ask', async () => {
    const store = new StubAsksV2Store();
    const { host } = await boot(store);
    await addElsewhere(host);
    const first = (await need(host)).json.ask as string;
    await ownerAnswers(store, first, 'reject');
    expect((await store.view('agenda').show(first as never))?.state).toBe('answered');
    expect((await call(host, 'GET', '/v1/tools', 'owner')).json.installs).toHaveLength(1);
    const second = await need(host);
    expect(second.json).toMatchObject({ repeat: false });
    expect(second.json.ask).not.toBe(first);
  }, 30_000);

  test('a lead ferret cannot allow it: the answer is refused and the ask stays open', async () => {
    const store = new StubAsksV2Store();
    const { host } = await boot(store);
    await addElsewhere(host);
    const ask = (await need(host)).json.ask as string;
    store.leads.set('f1', 'lead');
    await expect(
      store.view('lead').answer(ask as never, { effect: 'approve' }, { requestId: crypto.randomUUID() }),
    ).rejects.toThrow('only you can allow a tool');
    expect((await store.view('agenda').show(ask as never))?.state).toBe('open');
  }, 30_000);

  test('a tool that is not a package on this machine is refused at need time, in a sentence, with no ask', async () => {
    const store = new StubAsksV2Store();
    const { host } = await boot(store);
    const answer = await need(host, { tool: 'ghost' });
    expect(answer.status).toBe(200);
    expect(answer.json.refused).toContain('no tool ghost is known on this machine, so nothing can be installed');
    expect(store.asks.size).toBe(0);
  }, 30_000);

  test('a person gets a sentence (they have fy tool add), and a body that is not a need is a 400', async () => {
    const store = new StubAsksV2Store();
    const { host } = await boot(store);
    await addElsewhere(host);
    const asOwner = await call(host, 'POST', '/v1/tools/need', 'owner', { tool: 'aws', why: 'x' });
    expect(asOwner.json.refused).toContain('fy tool add');
    expect((await need(host, { why: '' })).status).toBe(400);
    expect(store.asks.size).toBe(0);
  }, 30_000);
});
