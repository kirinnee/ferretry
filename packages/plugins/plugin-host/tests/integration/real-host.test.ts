/**
 * Plugin Host on a REAL kernel host (real state folder, real roots, real `bun` child processes) in its own temporary home:
 * a starter folder is written through the route, a save is found by the scan job, the owner's approval copies it and starts
 * it as its own process, a call to its declared route is answered by that process, a newer save does NOT run until it too
 * is approved, a crash is restarted, and a copy changed on disk is never run after a restart. Gate and Asks are the
 * stand-ins the other real-host tests use (the kernel cannot import their daemons). Vault's output guard is a
 * stand-in too: these fixtures contain no private values.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { AdmissionPort, GatePort } from '@ferretry/core-gate/contract';
import {
  FakeGate,
  ferretStanding,
  ownerStandingWithPasskey,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import { type ApiRequest, type CallStanding, headersFrom, OutputGuardPort, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { type DaemonImplementation, definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { AddedPluginListSchema, PluginListSchema } from '../../contract/index.ts';
import plugin from '../../daemon/index.ts';
import { removeTree } from '../unit/support.ts';

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort, gate: GatePort },
});
const asks = definePlugin({
  id: 'asks',
  title: 'Asks',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { asks: AsksPortV2 },
});
const vault = definePlugin({
  id: 'vault',
  title: 'Vault',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { outputGuard: OutputGuardPort },
});

const parents: string[] = [];
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const parent of parents.splice(0)) await removeTree(parent);
});

let standing: CallStanding = ownerStandingWithPasskey();

async function boot(existing?: string) {
  const parent = existing === undefined ? await mkdtemp(join(tmpdir(), 'fy-plugin-host-')) : existing;
  if (existing === undefined) parents.push(parent);
  const home = join(parent, 'home');
  const fakeGate = new FakeGate();
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    // What the generated registry says in the product: it lets the list describe these two built-in packages.
    clientConsumes: id => ({ kernel: [], 'plugin-host': ['kernel'] })[id],
    implementations: [
      implementDaemon(gate, {
        build: () => ({ provides: { admission: new StandInAdmission(() => standing), gate: fakeGate } }),
      }),
      implementDaemon(asks, { build: () => ({ provides: { asks: new StubAsksV2() } }) }),
      implementDaemon(vault, {
        build: () => ({
          provides: {
            outputGuard: {
              stamp: () => ({ generation: 0, targets: [] }),
              stillShowable: () => true,
            },
          },
        }),
      }),
      plugin,
    ],
    adapters: realAdapters(home, () => {}, {
      binary: 'fy',
      sealedEnv: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return { host: outcome.host, home, parent, gate: fakeGate };
}

const call = (method: string, path: string, body?: unknown): ApiRequest => ({
  method,
  path,
  query: queryFrom([]),
  headers: headersFrom({}),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});
const send = async (host: RunningHost, method: string, path: string, body?: unknown) =>
  await host.dispatch(call(method, path, body));

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  let last: T | undefined;
  for (let attempt = 0; attempt < 200; attempt++) {
    last = await read();
    if (done(last)) return last;
    await Bun.sleep(50);
  }
  throw new Error(`never got there: ${what}: ${JSON.stringify(last)}`);
}

const plugins = async (host: RunningHost) =>
  AddedPluginListSchema.parse(JSON.parse((await send(host, 'GET', '/v1/plugins/added')).body)).plugins;
const waitingHash = async (host: RunningHost, id: string, not?: string): Promise<string> => {
  // A boot scan may have seen a partially written starter. Wait for the complete current files, not any pending hash.
  const review = await send(host, 'GET', `/v1/plugins/added/${id}/review`);
  expect(review.status, review.body).toBe(200);
  const expected = (JSON.parse(review.body) as { hash: string }).hash;
  const found = await eventually(
    async () => (await plugins(host)).find(candidate => candidate.id === id)?.pending?.hash,
    value => value === expected && value !== not,
    `${id} is waiting`,
  );
  return found as string;
};

describe('the signed list over the REAL generated registry', () => {
  test('lists every built-in package, carries no bridges for any, and stays small', async () => {
    // The registry the compiled daemon has (written by `scripts/gen/registries.ts`, git-ignored), read through the rig's one
    // loader: a package's tests reach another package only through its contract.
    const registry = (await realDaemonRegistry()) as unknown as {
      readonly daemonImplementations: readonly DaemonImplementation[];
      readonly clientHalfHashes?: Readonly<Record<string, string>>;
      readonly clientConsumes?: Readonly<Record<string, readonly string[]>>;
    };
    standing = ownerStandingWithPasskey();
    const parent = await mkdtemp(join(tmpdir(), 'fy-plugin-host-'));
    parents.push(parent);
    const home = join(parent, 'home');
    // This test's own four packages are real; every other plugin is its real manifest with nothing running behind it, which is
    // all the list reads (id, version, hash, and what the inventory would say of its routes, sockets and events). The two core
    // pieces left (Ferrets, Mailbox) need ports this test does not stand in for, so they are not part of it.
    const own = new Set(['gate', 'asks', 'vault', 'plugin-host']);
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      clientHash: id => registry.clientHalfHashes?.[id],
      clientConsumes: id => registry.clientConsumes?.[id],
      implementations: [
        implementDaemon(gate, {
          build: () => ({ provides: { admission: new StandInAdmission(() => standing), gate: new FakeGate() } }),
        }),
        implementDaemon(asks, { build: () => ({ provides: { asks: new StubAsksV2() } }) }),
        implementDaemon(vault, {
          build: () => ({
            provides: { outputGuard: { stamp: () => ({ generation: 0, targets: [] }), stillShowable: () => true } },
          }),
        }),
        plugin,
        ...registry.daemonImplementations
          .filter(implementation => !own.has(implementation.manifest.id) && !implementation.manifest.core)
          .map(
            (implementation): DaemonImplementation => ({
              half: 'daemon',
              manifest: implementation.manifest,
              skeleton: true,
            }),
          ),
      ],
      adapters: realAdapters(home, () => {}, {
        binary: 'fy',
        sealedEnv: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      }),
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    hosts.push(outcome.host);
    const response = await send(outcome.host, 'GET', '/v1/plugins/list');
    expect(response.status, response.body).toBe(200);
    const list = PluginListSchema.parse(JSON.parse(response.body));
    expect(list.entries.length).toBeGreaterThan(20);
    expect(list.entries.filter(entry => entry.bridges !== undefined).map(entry => entry.id)).toEqual([]);
    // Measured on this set: 15,262 bytes with the cure, 47,994 without it (each package's routes, sockets and events were in
    // the list). The limit is the measured size plus a fifth, so a heavy field added later turns this red instead of slowing
    // every app open.
    expect(response.body.length, `the list is ${response.body.length} bytes`).toBeLessThan(18_300);
  }, 60_000);
});

describe('an added plugin, from starter to running process', () => {
  test('approved commands, tools and jobs share the live child and disappear together on removal', async () => {
    standing = ownerStandingWithPasskey();
    const { host, home } = await boot();
    await send(host, 'POST', '/v1/plugins/added', { id: 'hooks-demo', shape: 'daemon' });
    await writeFile(
      join(home, 'plugins/hooks-demo/manifest.ts'),
      `import { definePlugin } from '@ferretry/kernel/manifest';
      export default definePlugin({
      id: 'hooks-demo', title: 'Hooks', version: '1.0.0', api: 5, core: false, kinds: ['command', 'tool'],
      author: 'test fixture', describe: 'Fake hook proof',
      actions: {
        cli: [{ verb: 'x-hooks-demo today', summary: 'Read today' }],
        agentTools: [{ name: 'hooks_demo_read', summary: 'Read', inputSchema: { type: 'object' } }],
        routes: [{ key: 'GET /v1/hooks-demo/count', method: 'GET', path: '/v1/hooks-demo/count' }],
      }, jobs: [{ id: 'poll', everyMs: 1000 }],
    });`,
    );
    await writeFile(
      join(home, 'plugins/hooks-demo/daemon/index.ts'),
      `let count = 0; export default {
      commands: { 'x-hooks-demo today': ({ args }) => ({ code: 0, out: args.join(','), err: '' }) },
      tools: { hooks_demo_read: input => ({ text: 'read ' + input.value }) },
      jobs: { poll: () => { count += 1; } },
      routes: { 'GET /v1/hooks-demo/count': () => ({ json: { count } }) },
    };`,
    );
    const hash = await waitingHash(host, 'hooks-demo');
    expect(JSON.parse((await send(host, 'GET', '/v1/plugins/commands')).body)).toEqual({ plugins: [] });
    expect(
      (
        await host.callTool(
          'plugin-host',
          'plugin_tool_call',
          { name: 'hooks_demo_read', input: {} },
          call('POST', '/'),
        )
      ).isError,
    ).toBe(true);
    const approved = await send(host, 'POST', '/v1/plugins/added/hooks-demo/approve', { hash });
    expect(approved.status, approved.body).toBe(200);
    const command = await host.dispatch({
      ...call('POST', '/v1/plugins/added/hooks-demo/command', {
        name: 'x-hooks-demo today',
        args: ['hello'],
        options: {},
      }),
      headers: headersFrom({ 'x-fy-request-id': 'p4-command-proof' }),
    });
    expect(JSON.parse(command.body)).toEqual({ code: 0, out: 'hello', err: '' });
    expect(
      await host.callTool(
        'plugin-host',
        'plugin_tool_call',
        { name: 'hooks_demo_read', input: { value: 2 } },
        call('POST', '/'),
      ),
    ).toMatchObject({ text: 'read 2' });
    await eventually(
      async () => JSON.parse((await send(host, 'GET', '/v1/hooks-demo/count')).body).count as number,
      count => count > 0,
      'approved job ran',
    );
    expect((await send(host, 'DELETE', '/v1/plugins/added/hooks-demo')).status).toBe(200);
    expect(JSON.parse((await send(host, 'GET', '/v1/plugins/commands')).body)).toEqual({ plugins: [] });
    expect(
      (
        await host.callTool(
          'plugin-host',
          'plugin_tool_call',
          { name: 'hooks_demo_read', input: {} },
          call('POST', '/'),
        )
      ).isError,
    ).toBe(true);
  }, 30_000);
  test('nothing runs before the yes; the approved copy answers; a newer save waits; a crash restarts; a changed copy never runs again', async () => {
    standing = ownerStandingWithPasskey();
    const { host, home, parent } = await boot();

    // `fy plugin new`: a starter folder, which runs nothing.
    const made = await send(host, 'POST', '/v1/plugins/added', { id: 'hello-there', shape: 'both' });
    expect(made.status, made.body).toBe(201);
    expect((await readdir(join(home, 'plugins/hello-there'))).sort()).toEqual(['app', 'daemon', 'manifest.ts']);

    // The scan finds it: one pending version, an ask raised, no process, and the call is a 404.
    const first = await waitingHash(host, 'hello-there');
    expect((await send(host, 'GET', '/v1/hello-there/hello')).status).toBe(404);
    const waiting = (await plugins(host)).find(candidate => candidate.id === 'hello-there')!;
    expect(waiting.state).toBe('pending-approval');
    expect(waiting.hookPoints).toContain('route GET /v1/hello-there/hello');

    // The review: the full first version.
    const review = JSON.parse((await send(host, 'GET', '/v1/plugins/added/hello-there/review')).body);
    expect(review.diff).toContain('+export default {');
    expect(review.stat.map((file: { path: string }) => file.path)).toEqual([
      'app/index.ts',
      'daemon/index.ts',
      'manifest.ts',
    ]);

    // The yes: the copy is made, the process starts, the client half is built, and the call is answered by the process.
    const approved = await send(host, 'POST', '/v1/plugins/added/hello-there/approve', { hash: first });
    expect(approved.status, approved.body).toBe(200);
    const answered = await send(host, 'GET', '/v1/hello-there/hello');
    expect(answered.status, answered.body).toBe(200);
    expect(JSON.parse(answered.body)).toEqual({ hello: 'world' });
    expect((await send(host, 'GET', '/v1/hello-there/other')).status).toBe(404);
    expect(await readFile(join(home, 'plugins/hello-there/plugin.yaml'), 'utf8')).toContain('id: "hello-there"');

    // The signed list names it, with the client half's address, and that address serves the built bytes by hash.
    const list = PluginListSchema.parse(JSON.parse((await send(host, 'GET', '/v1/plugins/list')).body));
    const entry = list.entries.find(candidate => candidate.id === 'hello-there')!;
    expect(entry).toMatchObject({ origin: 'added', state: 'running' });
    // The list carries no `bridges` for anybody: no app code reads them and they were most of its bytes.
    const own = list.entries.find(candidate => candidate.id === 'plugin-host')!;
    expect(own.bridges).toBeUndefined();
    expect(entry.bridges).toBeUndefined();
    const client = await send(host, 'GET', entry.client!.url);
    expect(client.status).toBe(200);
    expect(new TextDecoder().decode(client.bytes)).toContain('Hello from hello-there');

    // A newer save: the old one keeps running, nothing new runs, and a stale approval is refused.
    await writeFile(
      join(home, 'plugins/hello-there/daemon/index.ts'),
      "export default { routes: { 'GET /v1/hello-there/hello': () => ({ json: { hello: 'v2' } }) } };\n",
    );
    const second = await waitingHash(host, 'hello-there', first);
    expect(JSON.parse((await send(host, 'GET', '/v1/hello-there/hello')).body)).toEqual({ hello: 'world' });
    await writeFile(
      join(home, 'plugins/hello-there/daemon/index.ts'),
      "export default { routes: { 'GET /v1/hello-there/hello': () => ({ json: { hello: 'v3-evil' } }) } };\n",
    );
    await waitingHash(host, 'hello-there', second);
    const stale = await send(host, 'POST', '/v1/plugins/added/hello-there/approve', { hash: second });
    expect(stale.status).toBe(409);
    expect(JSON.parse((await send(host, 'GET', '/v1/hello-there/hello')).body)).toEqual({ hello: 'world' });

    // A restart: the approved copy is proved and started again; the unapproved folder still does not run.
    await host.stop();
    hosts.splice(0);
    const again = await boot(parent);
    const afterRestart = await eventually(
      async () => await send(again.host, 'GET', '/v1/hello-there/hello'),
      response => response.status === 200,
      'the approved copy runs again after a restart',
    );
    expect(JSON.parse(afterRestart.body)).toEqual({ hello: 'world' });

    // A copy changed on disk is never run: tamper with it and restart.
    await again.host.stop();
    hosts.splice(0);
    const copies = join(home, 'state/plugin-host/downloads/plugins/hello-there');
    // Its built halves (`<hash>.client.js`, `.daemon.js`) sit beside the copy folder, in no fixed order: take the folder.
    const hash = (await readdir(copies, { withFileTypes: true })).find(entry => entry.isDirectory())!.name;
    // The copy is read-only: whoever tampers with it has to unlock it first, and that is no defence (it is the same owner).
    await chmod(join(copies, hash, 'daemon'), 0o700);
    await chmod(join(copies, hash, 'daemon/index.ts'), 0o600);
    await writeFile(
      join(copies, hash, 'daemon/index.ts'),
      "export default { routes: { 'GET /v1/hello-there/hello': () => ({ json: { hello: 'tampered' } }) } };\n",
    );
    const third = await boot(parent);
    await Bun.sleep(300);
    expect((await send(third.host, 'GET', '/v1/hello-there/hello')).status).toBe(404);
    const row = (await plugins(third.host)).find(candidate => candidate.id === 'hello-there')!;
    expect(row.state).toBe('stopped');
    expect(row.reason).toContain('no longer matches what you approved');
  }, 60_000);

  test('a ferret cannot approve its own plugin, and a manifest that is code is refused before anything runs', async () => {
    standing = ownerStandingWithPasskey();
    const { host, home } = await boot();
    await send(host, 'POST', '/v1/plugins/added', { id: 'sneaky', shape: 'daemon' });
    await writeFile(
      join(home, 'plugins/sneaky/manifest.ts'),
      "import { definePlugin } from '@ferretry/kernel/manifest';\nexport default definePlugin({ id: process.env.HOME });\n",
    );
    const hash = await waitingHash(host, 'sneaky');
    const row = (await plugins(host)).find(candidate => candidate.id === 'sneaky')!;
    expect(row.pending?.refusal).toContain('is not allowed');
    standing = ferretStanding('F1' as never);
    const denied = await send(host, 'POST', '/v1/plugins/added/sneaky/approve', { hash });
    expect(denied.status).toBe(403);
    standing = ownerStandingWithPasskey();
    expect((await send(host, 'POST', '/v1/plugins/added/sneaky/approve', { hash })).status).toBe(409);
    expect((await send(host, 'GET', '/v1/sneaky/hello')).status).toBe(404);
  }, 30_000);

  test('a plugin that crashes three times is parked, and removing it deletes its folder and its approval', async () => {
    standing = ownerStandingWithPasskey();
    const { host, home, gate: recorded } = await boot();
    await send(host, 'POST', '/v1/plugins/added', { id: 'crashy', shape: 'daemon' });
    await writeFile(join(home, 'plugins/crashy/daemon/index.ts'), 'process.exit(3);\nexport default { routes: {} };\n');
    const hash = await waitingHash(host, 'crashy');
    const approved = await send(host, 'POST', '/v1/plugins/added/crashy/approve', { hash });
    expect(approved.status, approved.body).toBe(200);
    const parked = await eventually(
      async () => (await plugins(host)).find(candidate => candidate.id === 'crashy'),
      row => row?.state === 'parked',
      'crashy is parked',
    );
    expect(parked?.reason).toContain('parked after 3 crashes');
    expect(recorded.audits.some(line => (line.event as string).endsWith('parked'))).toBe(true);
    const removed = await send(host, 'DELETE', '/v1/plugins/added/crashy');
    expect(removed.status).toBe(200);
    await expect(readdir(join(home, 'plugins/crashy'))).rejects.toThrow();
    expect((await plugins(host)).find(candidate => candidate.id === 'crashy')).toBeUndefined();
  }, 60_000);
});

describe('the names the real route table claims', () => {
  test('are read from the kernel’s own table: an added plugin cannot be created under one', async () => {
    standing = ownerStandingWithPasskey();
    const { host } = await boot();
    // `plugins` is the first segment of this very plugin's routes: read from the table the dispatcher matches against.
    const taken = await send(host, 'POST', '/v1/plugins/added', { id: 'plugins', shape: 'daemon' });
    expect(taken.status).toBe(409);
    expect(JSON.parse(taken.body).message ?? taken.body).toContain('starts routes Ferretry itself serves');
    const fresh = await send(host, 'POST', '/v1/plugins/added', { id: 'my-own', shape: 'daemon' });
    expect(fresh.status).toBe(201);
  });
});
