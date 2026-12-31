/**
 * Update and undo (REG TL-5) on a REAL kernel host, with a fake `nix` and a stand-in Nix channel: a ferret asks for the newer
 * version, the owner allows it on the same ask as any tool request, only that project is pinned, undo goes back, and a
 * person updates directly. A ferret cannot do the person's acts.
 *
 * The stand-in Nix gives each version its own folder, roots it where `--out-link` says, can be told it is offline, and the
 * test can collect every folder nothing roots. So what undo and a restart need is shown to be there, not assumed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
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
const OTHER = { id: '22222222-2222-4222-8222-222222222222', name: 'office', path: '/work/office' };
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

/** The stand-in `nix`. `$root` holds its store, its log of calls, and the flags `offline`, `slow` and `crashed`. */
const nix = (root: string) => `#!/bin/sh
root='${root}'
if [ "$1" = build ] && [ "$2" = --offline ]; then for selected; do :; done; ln -sfn "$selected" "$4"; echo "$selected"; exit 0; fi
printf '%s\\n' "$*" >> "$root/nix.log"
for last; do :; done
version=1.0.0
case "$last" in *${PIN}*) version=2.0.0 ;; esac
if [ "$1" = path-info ]; then [ -d "$last" ]; exit; fi
if [ -f "$root/offline" ]; then echo 'error: unable to download' >&2; exit 1; fi
case "$*" in
  *prefetch*) echo '{"hash":"${NEW_LOCK}"}' ;;
  eval*) printf %s "$version" ;;
  build*)
    if [ "$version" = 2.0.0 ]; then
      while [ -f "$root/slow" ]; do sleep 0.05; done
      if [ -f "$root/crashed" ]; then exit 1; fi
    fi
    out="$root/store/$version-aws"
    mkdir -p "$out/bin"
    printf '#!/bin/sh\\necho "aws %s $*"\\n' "$version" > "$out/bin/aws"
    chmod 755 "$out/bin/aws"
    if [ "$2" = --out-link ]; then ln -sfn "$out" "$3"; fi
    echo "$out" ;;
esac
`;

async function boot(store: StubAsksV2Store, again?: string) {
  root = again ?? (await mkdtemp(join(tmpdir(), 'fy-tool-update-')));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  await mkdir(bin, { recursive: true });
  await mkdir(join(root, 'store'), { recursive: true });
  await writeFile(join(bin, 'nix'), nix(root));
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
    ['office', { package: { manifest: pkg, skill: skill() } }],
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
const offer = async (host: RunningHost) =>
  (
    await call(host, 'GET', '/v1/tools/update-offer', 'owner', undefined, [
      ['tool', 'aws'],
      ['project', 'ferretry'],
    ])
  ).json;
const fileOf = async (home: string, project: string) =>
  await readFile(join(home, 'config/tool-installs', `${project}.yaml`), 'utf8');

const until = async (what: () => Promise<boolean>) => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await what()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('it never happened');
};

/** What `aws ok` prints now, waiting out a build. */
async function run(host: RunningHost): Promise<string> {
  // biome-ignore lint/suspicious/noExplicitAny: a route’s JSON, asserted field by field
  let ran: any;
  await until(async () => {
    ran = (await call(host, 'POST', '/v1/tools/run', 'owner', { tool: 'aws', argv: ['ok'], cwd: PROJECT.path })).json;
    return !String(ran.refused ?? '').includes('still building');
  });
  return ran.stdout ?? ran.refused;
}

/** Every folder of the stand-in store that something under the daemon's home links to: a Nix GC root. */
async function rooted(folder: string): Promise<readonly string[]> {
  const found: string[] = [];
  // The daemon clears used-up builds while this walks: a folder that is gone roots nothing.
  const gone = (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  };
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(gone)) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) found.push(...(await readlink(path).then(link => [link], gone)));
    else if (entry.isDirectory()) found.push(...(await rooted(path)));
  }
  return found;
}

/** A garbage collection: what nothing roots goes. Answers what is left. */
async function collect(home: string): Promise<readonly string[]> {
  const kept = new Set(await rooted(home));
  for (const name of await readdir(join(root, 'store'))) {
    const path = join(root, 'store', name);
    if (!kept.has(path)) await rm(path, { recursive: true });
  }
  return (await readdir(join(root, 'store'))).toSorted();
}

const calls = async () => (await readFile(join(root, 'nix.log'), 'utf8')).split('\n');
const flag = async (name: string, on: boolean) =>
  on ? await writeFile(join(root, name), '') : await rm(join(root, name), { force: true });

describe('update and undo on a real host', () => {
  test('a ferret asks with both programs whole, the owner allows, only that project moves, and undo needs no build and no network; a ferret nobody started updates by itself', async () => {
    const store = new StubAsksV2Store();
    const { host, home } = await boot(store);
    await install(host);
    expect(await run(host)).toBe('aws 1.0.0 ok\n');

    expect((await updates(host)).rows).toMatchObject([
      { tool: 'aws', version: '1.0.0', next: { version: '2.0.0', rev: PIN } },
    ]);

    const asked = await call(host, 'POST', '/v1/tools/need', 'ferret', { tool: 'aws', why: 'a fix', update: true });
    expect(asked.status, JSON.stringify(asked.json)).toBe(200);
    const ask = asked.json.ask as string;
    const shown = await store.view('agenda').show(ask as never);
    expect(shown?.title).toContain('F1 wants to update aws');
    // The ask's page shows `why`: both versions and both programs, whole, ahead of the ferret's own words.
    for (const words of [
      'aws: 1.0.0 → 2.0.0',
      'address `nixpkgs#aws`',
      `hash \`${LOCK}\``,
      `revision \`${PIN}\``,
      `hash \`${NEW_LOCK}\``,
      'F1 says:\n> a fix',
    ])
      expect(shown?.why).toContain(words);
    expect(
      (await call(host, 'POST', '/v1/tools/need', 'ferret', { tool: 'aws', why: 'again', update: true })).json,
    ).toEqual({ ask, repeat: true });
    expect((await call(host, 'GET', '/v1/tools/needs', 'owner')).json.needs).toMatchObject([
      { ask, tool: 'aws', update: true },
    ]);
    expect(await fileOf(home, PROJECT.id)).not.toContain('pin:');

    await store
      .view('agenda')
      .answer(ask as never, { effect: 'approve' }, { requestId: crypto.randomUUID(), by: 'host' });
    expect((await store.view('agenda').show(ask as never))?.state).toBe('answered');
    const pinned = await fileOf(home, PROJECT.id);
    expect(pinned).toContain(PIN);
    expect(pinned).toContain('2.0.0');
    expect(await fileOf(home, OTHER.id)).not.toContain('pin:');
    await until(async () => (await updates(host)).rows[0]?.build === undefined);
    expect(await run(host)).toBe('aws 2.0.0 ok\n');
    // Both are rooted, so a collection takes neither.
    expect(await collect(home)).toEqual(['1.0.0-aws', '2.0.0-aws']);

    await flag('offline', true);
    const before = (await calls()).length;
    const undone = await call(host, 'POST', '/v1/tools/undo', 'owner', { tool: 'aws', project: 'ferretry' });
    expect(undone.json, JSON.stringify(undone.json)).toMatchObject({ version: '1.0.0', from: '2.0.0' });
    expect(await run(host)).toBe('aws 1.0.0 ok\n');
    expect((await calls()).slice(before).filter(line => line.startsWith('build'))).toEqual([]);
    expect(await fileOf(home, PROJECT.id)).not.toContain(PIN);
    expect((await call(host, 'POST', '/v1/tools/undo', 'owner', { tool: 'aws', project: 'ferretry' })).status).toBe(
      409,
    );
    // The undo step is used up: the new program's root goes, and the next collection takes it.
    await until(async () => (await rooted(home)).every(path => path.endsWith('1.0.0-aws')));
    expect(await collect(home)).toEqual(['1.0.0-aws']);
    await flag('offline', false);

    // A ferret that nobody started does it itself, and takes it back.
    const approve = await offer(host);
    expect(approve).toMatchObject({
      from: { ref: 'nixpkgs#aws', lock: LOCK, version: '1.0.0' },
      to: { ref: `github:NixOS/nixpkgs/${PIN}#aws`, lock: NEW_LOCK, version: '2.0.0' },
    });
    const body = { tool: 'aws', project: 'ferretry', approve };
    const own = await call(host, 'POST', '/v1/tools/update', 'ferret', body);
    expect(own.json, JSON.stringify(own.json)).toMatchObject({ version: '2.0.0', from: '1.0.0' });
    const back = await call(host, 'POST', '/v1/tools/undo', 'ferret', { tool: 'aws', project: 'ferretry' });
    expect(back.json, JSON.stringify(back.json)).toMatchObject({ version: '1.0.0', from: '2.0.0' });
    const stale = await call(host, 'POST', '/v1/tools/update', 'owner', {
      ...body,
      approve: { ...approve, install: 'another' },
    });
    expect(stale.status).toBe(409);
    expect(JSON.stringify(stale.json)).toContain('This changed since you looked');
    const moved = await call(host, 'POST', '/v1/tools/update', 'owner', body);
    expect(moved.json, JSON.stringify(moved.json)).toMatchObject({ version: '2.0.0', from: '1.0.0' });
    expect((await call(host, 'POST', '/v1/tools/update', 'owner', { tool: 'aws', approve: 'x' })).status).toBe(400);
    expect((await call(host, 'GET', '/v1/tools/update-offer', 'owner')).status).toBe(400);
    await until(async () => (await updates(host)).rows[0]?.build === undefined);

    // Removed from both projects, nothing is rooted any more.
    for (const project of ['ferretry', 'office'])
      await call(host, 'DELETE', '/v1/tools/installs/aws/work', 'owner', undefined, [['project', project]]);
    await until(async () => (await rooted(home)).length === 0);
    expect(await collect(home)).toEqual([]);
  }, 60_000);

  test('a restart in the middle of an update, offline: the old program runs at once, and nothing claims the new one', async () => {
    const store = new StubAsksV2Store();
    const first = await boot(store);
    await install(first.host);
    expect(await run(first.host)).toBe('aws 1.0.0 ok\n');
    await flag('slow', true);
    const body = { tool: 'aws', project: 'ferretry', approve: await offer(first.host) };
    expect((await call(first.host, 'POST', '/v1/tools/update', 'owner', body)).status).toBe(200);
    // The new one is still building, and the old one is what runs.
    expect((await updates(first.host)).rows[0]).toMatchObject({
      version: '2.0.0',
      build: { state: 'building' },
      runs: { version: '1.0.0' },
    });
    await until(async () => (await calls()).some(line => line.startsWith('build') && line.includes(PIN)));
    await first.host.stop();
    hosts.splice(hosts.indexOf(first.host), 1);
    // The interrupted build dies with the daemon: it leaves nothing.
    await flag('crashed', true);
    await flag('slow', false);
    await flag('offline', true);
    expect(await collect(first.home)).toEqual(['1.0.0-aws']);

    const { host } = await boot(store, root);
    expect(await run(host)).toBe('aws 1.0.0 ok\n');
    await until(async () => (await updates(host)).rows[0]?.build?.state === 'failed');
    expect((await updates(host)).rows[0]).toMatchObject({ version: '2.0.0', runs: { version: '1.0.0' } });
    await call(host, 'POST', '/v1/tools/undo', 'owner', { tool: 'aws', project: 'ferretry' });
    expect(await run(host)).toBe('aws 1.0.0 ok\n');
    expect((await updates(host)).rows).toMatchObject([{ version: '1.0.0' }]);
    expect((await updates(host)).rows[0]).not.toHaveProperty('build');
  }, 60_000);
});
