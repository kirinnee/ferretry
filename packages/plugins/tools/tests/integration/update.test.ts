/**
 * Update and undo (REG TL-5) on a REAL kernel host, with a fake `nix` and a stand-in Nix channel: a ferret asks for the newer
 * version, the owner allows it on the same ask as any tool request, only that project is pinned, undo goes back, and a
 * person updates directly. A ferret cannot do the person's acts.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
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
import { LOCK, manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };
const OTHER = { id: '22222222-2222-4222-8222-222222222222', name: 'liftoff', path: '/work/liftoff' };
const PIN = 'c'.repeat(40);
const NEW_LOCK = `sha256-${'C'.repeat(43)}=`;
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

let root: string;
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await rm(root, { recursive: true, force: true });
});

const channel = async (url: string | URL): Promise<Response> => {
  const address = String(url);
  if (address === 'https://channels.nixos.org/nixos-unstable/git-revision')
    return new Response(null, { status: 302, headers: { location: `${RELEASE}git-revision` } });
  if (address === `${RELEASE}git-revision`) return new Response(PIN);
  return new Response(brotliCompressSync(Buffer.from(JSON.stringify({ packages: { aws: { version: '2.0.0' } } }))));
};

async function boot(store: StubAsksV2Store) {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-update-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const out = join(root, 'store', 'abc-aws');
  await mkdir(bin, { recursive: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  await writeFile(join(out, 'bin', 'aws'), '#!/bin/sh\necho "ran $*"\n');
  await chmod(join(out, 'bin', 'aws'), 0o755);
  // `nix`: builds answer the one folder; the pinned revision holds 2.0.0 and anything else 1.0.0.
  await writeFile(
    join(bin, 'nix'),
    `#!/bin/sh
case "$*" in
  *prefetch*) echo '{"hash":"${NEW_LOCK}"}' ;;
  eval*${PIN}*) printf 2.0.0 ;;
  eval*) printf 1.0.0 ;;
  *) echo ${out} ;;
esac
`,
  );
  await chmod(join(bin, 'nix'), 0o755);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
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
        build: () => ({ provides: { projects: { list: async () => [PROJECT, OTHER] } as never } }),
      }),
      vaultStandIn(new FakeVault(), new Map()),
      ferretsStandIn(PROJECT.path),
      asksStandIn(store),
      toolsDaemon,
    ],
    adapters: {
      ...realAdapters(home, () => {}, { binary: 'fy', sealedEnv: { PATH: `${bin}:/usr/bin:/bin`, HOME: root } }),
      fetch: { request: channel },
    },
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return { host: outcome.host, home };
}

async function call(
  host: RunningHost,
  method: string,
  path: string,
  caller: 'ferret' | 'owner',
  body?: unknown,
  query: [string, string][] = [],
) {
  const request: ApiRequest = {
    method,
    path,
    query: queryFrom(query),
    headers: headersFrom({ 'x-test-caller': caller, 'x-fy-request-id': crypto.randomUUID() }),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
  const response = await host.dispatch(request);
  // biome-ignore lint/suspicious/noExplicitAny: a route’s JSON, asserted field by field
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

/** `aws` from nixpkgs, installed in both projects. */
async function install(host: RunningHost) {
  const pkg = manifest({
    bin: 'aws',
    secrets: [],
    setup: { kind: 'none' },
    flake: { ref: 'nixpkgs#aws', lock: LOCK },
  });
  for (const [project, source] of [
    ['liftoff', { package: { manifest: pkg, skill: skill() } }],
    ['ferretry', { tool: 'aws' }],
  ] as const) {
    const added = await call(host, 'POST', '/v1/tools/installs', 'owner', {
      project,
      as: 'work',
      skipSignIn: true,
      ...source,
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
  }
}

const updates = async (host: RunningHost) =>
  (await call(host, 'GET', '/v1/tools/updates', 'owner', undefined, [['project', 'ferretry']])).json;
const fileOf = async (home: string, project: string) =>
  await readFile(join(home, 'config/tool-installs', `${project}.yaml`), 'utf8');

describe('update and undo on a real host', () => {
  test('a ferret asks, the owner allows, only that project moves, undo goes back and a person updates directly', async () => {
    const store = new StubAsksV2Store();
    const { host, home } = await boot(store);
    await install(host);

    expect(await updates(host)).toEqual({
      rows: [
        {
          project: { id: PROJECT.id, name: PROJECT.name },
          tool: 'aws',
          version: '1.0.0',
          next: { version: '2.0.0', rev: PIN },
        },
      ],
    });

    const asked = await call(host, 'POST', '/v1/tools/need', 'ferret', { tool: 'aws', why: 'a fix', update: true });
    expect(asked.status, JSON.stringify(asked.json)).toBe(200);
    const ask = asked.json.ask as string;
    const shown = await store.view('agenda').show(ask as never);
    expect(shown?.title).toContain('f1 wants to update aws to 2.0.0 in ferretry');
    expect(shown?.context).toContain('aws: 1.0.0 → 2.0.0');
    expect(
      (await call(host, 'POST', '/v1/tools/need', 'ferret', { tool: 'aws', why: 'again', update: true })).json,
    ).toEqual({ ask, repeat: true });
    expect((await call(host, 'GET', '/v1/tools/needs', 'owner')).json.needs).toMatchObject([
      { ask, tool: 'aws', update: true },
    ]);
    // Asking changes nothing.
    expect(await fileOf(home, PROJECT.id)).not.toContain('pin:');

    await store
      .view('agenda')
      .answer(ask as never, { effect: 'approve' }, { requestId: crypto.randomUUID(), by: 'host' });
    expect((await store.view('agenda').show(ask as never))?.state).toBe('answered');
    const pinned = await fileOf(home, PROJECT.id);
    expect(pinned).toContain(PIN);
    expect(pinned).toContain('2.0.0');
    expect(await fileOf(home, OTHER.id)).not.toContain('pin:');
    expect((await updates(host)).rows[0]).toMatchObject({ version: '2.0.0', undo: { version: '1.0.0' } });

    const undone = await call(host, 'POST', '/v1/tools/undo', 'owner', { tool: 'aws', project: 'ferretry' });
    expect(undone.json, JSON.stringify(undone.json)).toMatchObject({ version: '1.0.0', from: '2.0.0' });
    expect(await fileOf(home, PROJECT.id)).not.toContain(PIN);
    expect((await call(host, 'POST', '/v1/tools/undo', 'owner', { tool: 'aws', project: 'ferretry' })).status).toBe(
      409,
    );

    // A ferret asks; it does not do.
    const body = { tool: 'aws', project: 'ferretry', to: PIN };
    expect((await call(host, 'POST', '/v1/tools/update', 'ferret', body)).status).toBe(403);
    expect((await call(host, 'POST', '/v1/tools/undo', 'ferret', { tool: 'aws' })).status).toBe(403);
    const moved = await call(host, 'POST', '/v1/tools/update', 'owner', body);
    expect(moved.json, JSON.stringify(moved.json)).toMatchObject({ version: '2.0.0', from: '1.0.0' });
    expect((await call(host, 'POST', '/v1/tools/update', 'owner', { tool: 'aws', to: 'nope' })).status).toBe(400);

    // The tool runs throughout: the new one once it has built.
    // biome-ignore lint/suspicious/noExplicitAny: a route’s JSON, asserted field by field
    let ran: any;
    for (let tries = 0; tries < 100; tries += 1) {
      ran = await call(host, 'POST', '/v1/tools/run', 'owner', { tool: 'aws', argv: ['ok'], cwd: PROJECT.path });
      if (!String(ran.json.refused ?? '').includes('still building')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(ran.json, JSON.stringify(ran.json)).toMatchObject({ exitCode: 0, stdout: 'ran ok\n' });
  }, 60_000);
});
