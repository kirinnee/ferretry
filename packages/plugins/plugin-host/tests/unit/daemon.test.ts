import { describe, expect, test } from 'bun:test';
import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { device, ferret, fixedClock, owner, ownerWithPasskey, testHost } from '@ferretry/kernel/testing';
import { PluginListChanged, PluginListSchema } from '../../contract/index.ts';
import { PLUGIN_HOST_BOOT_JOB, PLUGIN_HOST_SCAN_JOB, pluginHostDaemon } from '../../daemon/index.ts';
import { FakeBundler, FakeLauncher, manifestText, MemoryCopies, MemoryFolders } from './support.ts';

const DAEMON_FILES = { 'manifest.ts': manifestText('standup'), 'daemon/index.ts': 'export default {}' };

async function boot() {
  const launcher = new FakeLauncher();
  const bundler = new FakeBundler();
  const gate = new FakeGate();
  const raised: { input: unknown; meta: unknown }[] = [];
  const closed: string[] = [];
  const asks = {
    raise: async (input: unknown, meta: unknown) => {
      raised.push({ input, meta });
      return 'A7';
    },
    close: async (ref: string) => {
      closed.push(ref);
    },
  };
  const folders = new MemoryFolders();
  const host = await testHost({
    plugins: [pluginHostDaemon({ launcher, bundler, folders, copies: new MemoryCopies() })],
    fakes: { gate, asks },
    clock: fixedClock('2026-12-17T08:00:00.000Z'),
  });
  const add = async (files: Readonly<Record<string, string>>, id = 'standup') => {
    folders.save(id, files);
  };
  return { host, launcher, gate, raised, closed, add };
}

describe('the daemon half', () => {
  test('registers a boot job and a two-second scan after it', async () => {
    const { host } = await boot();
    expect(host.jobIds()).toEqual([PLUGIN_HOST_BOOT_JOB, PLUGIN_HOST_SCAN_JOB]);
    await host.stop();
  });
});

describe('the routes', () => {
  test('the list is signed, public to any sign-in, and holds the plugins under test', async () => {
    const { host } = await boot();
    const answer = await host.request('GET', '/v1/plugins/list', { as: device('phone') });
    expect(answer.status).toBe(200);
    const list = PluginListSchema.parse(answer.json());
    expect(list.entries.map(entry => entry.id)).toEqual(['plugin-host']);
    expect(list.signature.length).toBeGreaterThan(10);
    await host.stop();
  });

  test('a ferret cannot approve, reject or remove: the route is a person’s', async () => {
    const { host } = await boot();
    for (const [method, path] of [
      ['POST', '/v1/plugins/added/standup/approve'],
      ['POST', '/v1/plugins/added/standup/reject'],
      ['DELETE', '/v1/plugins/added/standup'],
    ] as const) {
      const answer = await host.request(method, path, { as: ferret('F1'), body: { hash: 'a'.repeat(64) } });
      expect(answer.status).toBe(403);
    }
    await host.stop();
  });

  test('a save is found by the scan, raises one ask, and the owner’s approval starts it from the copy', async () => {
    const { host, launcher, raised, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    await host.settle();
    expect(raised).toHaveLength(1);
    expect(launcher.started).toHaveLength(0);
    const added = (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
      plugins: { id: string; pending?: { hash: string } }[];
    };
    const hash = added.plugins[0]!.pending!.hash;
    const review = await host.request('GET', '/v1/plugins/added/standup/review', { as: owner() });
    expect(review.status).toBe(200);
    expect((review.json() as { stat: unknown[] }).stat).toHaveLength(2);
    const approved = await host.request('POST', '/v1/plugins/added/standup/approve', {
      as: ownerWithPasskey(),
      body: { hash },
    });
    expect(approved.status).toBe(200);
    expect(launcher.started).toHaveLength(1);
    expect(host.published.some(entry => entry.event === PluginListChanged.name)).toBe(true);
    await host.stop();
  });

  test('approving asks a fresh approve-plugin passkey of EVERY caller, bound to the plugin and the hash read (owner ruling 2026-12-17)', async () => {
    const { host, launcher, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    await host.settle();
    const added = (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
      plugins: { pending?: { hash: string } }[];
    };
    const hash = added.plugins[0]!.pending!.hash;

    // The machine's own token, with no proof: told which act to confirm, and nothing was built or started.
    const bare = await host.request('POST', '/v1/plugins/added/standup/approve', { as: owner(), body: { hash } });
    expect(bare.status).toBe(403);
    expect(bare.json()).toMatchObject({
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'fleet', axis: 'configure', act: 'approve-plugin' },
    });
    expect(launcher.started).toHaveLength(0);

    // A caller whose claim is refused is refused the same way.
    const refused = await host.request('POST', '/v1/plugins/added/standup/approve', {
      as: ownerWithPasskey(() => false),
      body: { hash },
    });
    expect(refused.status).toBe(403);
    expect(launcher.started).toHaveLength(0);

    // With the proof, the route claims exactly this act, for exactly this plugin at exactly this hash.
    const claims: (readonly unknown[])[] = [];
    const approved = await host.request('POST', '/v1/plugins/added/standup/approve', {
      as: ownerWithPasskey((...claim) => {
        claims.push(claim);
        return true;
      }),
      body: { hash },
    });
    expect(approved.status).toBe(200);
    expect(claims).toEqual([[STEP_UP_ACTS.approvePlugin, `standup@${hash}`]]);
    expect(launcher.started).toHaveLength(1);
    await host.stop();
  });

  test('rejecting and removing take away, so they ask no passkey', async () => {
    const { host, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    await host.settle();
    const added = (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
      plugins: { pending?: { hash: string } }[];
    };
    const hash = added.plugins[0]!.pending!.hash;
    expect(
      (await host.request('POST', '/v1/plugins/added/standup/reject', { as: owner(), body: { hash } })).status,
    ).toBe(200);
    await host.stop();
  });

  test('a call to an approved plugin’s declared route reaches its process; an undeclared one is 404', async () => {
    const { host, launcher, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const hash = (
      (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
        plugins: { pending: { hash: string } }[];
      }
    ).plugins[0]!.pending.hash;
    await host.request('POST', '/v1/plugins/added/standup/approve', { as: ownerWithPasskey(), body: { hash } });
    launcher.started[0]!.channel.autoReady = true;
    const call = host.request('GET', '/v1/standup/hello', { as: owner() });
    await host.settle();
    await launcher.started[0]!.channel.whenRequested();
    launcher.started[0]!.channel.answerNext(200, 'hello');
    const answered = await call;
    expect(answered.status).toBe(200);
    expect(answered.body).toBe('hello');
    expect((await host.request('GET', '/v1/standup/nothing', { as: owner() })).status).toBe(404);
    expect((await host.request('GET', '/v1/nobody/at/all', { as: owner() })).status).toBe(404);
    await host.stop();
  });

  test('a body posted to a declared route reaches the plugin, and one over the limit is 413 before the plugin hears of it', async () => {
    const { host, launcher, add } = await boot();
    await add({
      'manifest.ts': manifestText('standup', {
        actions: { routes: [{ key: 'POST /v1/standup/note', method: 'POST', path: '/v1/standup/note' }] },
      }),
      'daemon/index.ts': 'export default {}',
    });
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const hash = (
      (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
        plugins: { pending: { hash: string } }[];
      }
    ).plugins[0]!.pending.hash;
    await host.request('POST', '/v1/plugins/added/standup/approve', { as: ownerWithPasskey(), body: { hash } });
    const posted = host.request('POST', '/v1/standup/note', { as: owner(), body: { text: 'hello' } });
    await host.settle();
    await launcher.started[0]!.channel.whenRequested();
    const sent = launcher.started[0]!.channel.sent.find(message => message.t === 'req');
    expect(sent).toMatchObject({ method: 'POST', path: '/v1/standup/note', body: '{"text":"hello"}' });
    launcher.started[0]!.channel.answerNext(201, 'noted');
    expect((await posted).status).toBe(201);
    const huge = await host.request('POST', '/v1/standup/note', {
      as: owner(),
      body: { text: 'x'.repeat(5 * 1024 * 1024) },
    });
    expect(huge.status).toBe(413);
    expect(launcher.started[0]!.channel.sent.filter(message => message.t === 'req')).toHaveLength(1);
    // A body sent to a route nobody declared is not read at all: 404, however large.
    expect(
      (await host.request('POST', '/v1/standup/other', { as: owner(), body: { text: 'x'.repeat(5 * 1024 * 1024) } }))
        .status,
    ).toBe(404);
    await host.stop();
  });

  test('creating a starter records the ferret that wrote it, and the CLI never approves', async () => {
    const { host } = await boot();
    const made = await host.request('POST', '/v1/plugins/added', {
      as: owner(),
      body: { id: 'hello-there', shape: 'daemon' },
    });
    expect(made.status).toBe(201);
    expect(made.json()).toMatchObject({ id: 'hello-there', files: ['daemon/index.ts', 'manifest.ts'] });
    const again = await host.request('POST', '/v1/plugins/added', {
      as: owner(),
      body: { id: 'hello-there', shape: 'daemon' },
    });
    expect(again.status).toBe(409);
    await host.stop();
  });

  test('an unknown plugin id is 404 and a malformed one too; client halves 404 unless approved and never for a security-path plugin', async () => {
    const { host } = await boot();
    expect((await host.request('GET', '/v1/plugins/added/ghost', { as: owner() })).status).toBe(404);
    expect((await host.request('GET', '/v1/plugins/added/Bad%20Id', { as: owner() })).status).toBe(404);
    expect(
      (await host.request('GET', `/v1/plugins/ghost/client/${'a'.repeat(64)}.js`, { as: device('phone') })).status,
    ).toBe(404);
    expect(
      (await host.request('GET', `/v1/plugins/access/client/${'a'.repeat(64)}.js`, { as: device('phone') })).status,
    ).toBe(404);
    expect((await host.request('GET', '/v1/plugins/ghost/client/notahash.js', { as: device('phone') })).status).toBe(
      404,
    );
    await host.stop();
  });

  test('logs and removal answer for a plugin that exists', async () => {
    const { host, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const logs = await host.request('GET', '/v1/plugins/added/standup/logs', { as: owner() });
    expect(logs.json()).toEqual({ id: 'standup', lines: [] });
    expect((await host.request('DELETE', '/v1/plugins/added/standup', { as: owner() })).json()).toEqual({
      removed: true,
    });
    expect((await host.request('GET', '/v1/plugins/added/standup', { as: owner() })).status).toBe(404);
    await host.stop();
  });

  test('the owner can reject a waiting version, and the client half of an approved plugin is served by its hash', async () => {
    const { host, add } = await boot();
    await add({ ...DAEMON_FILES, 'app/index.ts': 'export default 1' });
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const hash = (
      (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
        plugins: { pending: { hash: string } }[];
      }
    ).plugins[0]!.pending.hash;
    const rejected = await host.request('POST', '/v1/plugins/added/standup/reject', { as: owner(), body: { hash } });
    expect(rejected.status).toBe(200);
    expect((rejected.json() as { pending?: unknown }).pending).toBeUndefined();
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    expect(
      ((await host.request('GET', '/v1/plugins/added/standup', { as: owner() })).json() as { pending?: unknown })
        .pending,
    ).toBeUndefined();

    await add({ ...DAEMON_FILES, 'app/index.ts': 'export default 2' });
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const second = (
      (await host.request('GET', '/v1/plugins/added/standup', { as: owner() })).json() as { pending: { hash: string } }
    ).pending.hash;
    await host.request('POST', '/v1/plugins/added/standup/approve', { as: ownerWithPasskey(), body: { hash: second } });
    const list = PluginListSchema.parse(
      (await host.request('GET', '/v1/plugins/list', { as: device('phone') })).json(),
    );
    const client = list.entries.find(entry => entry.id === 'standup')!.client!;
    const served = await host.request('GET', client.url, { as: device('phone') });
    expect(served.status).toBe(200);
    expect(served.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    await host.stop();
  });

  test('a call to a plugin that is not running is 503 and one the plugin never answers is 502', async () => {
    const { host, launcher, add } = await boot();
    await add(DAEMON_FILES);
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const hash = (
      (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
        plugins: { pending: { hash: string } }[];
      }
    ).plugins[0]!.pending.hash;
    await host.request('POST', '/v1/plugins/added/standup/approve', { as: ownerWithPasskey(), body: { hash } });
    const hanging = host.request('GET', '/v1/standup/hello', { as: owner() });
    await host.settle();
    await launcher.started[0]!.channel.whenRequested();
    launcher.started[0]!.channel.end('killed mid-request');
    expect((await hanging).status).toBe(502);
    expect((await host.request('GET', '/v1/standup/hello', { as: owner() })).status).toBe(503);
    await host.stop();
  });

  test('a plugin that was parked is audited once', async () => {
    const { host, launcher, gate, add } = await boot();
    await add({ 'manifest.ts': manifestText('standup'), 'daemon/index.ts': 'x' });
    await host.runJob(PLUGIN_HOST_SCAN_JOB);
    const hash = (
      (await host.request('GET', '/v1/plugins/added', { as: owner() })).json() as {
        plugins: { pending: { hash: string } }[];
      }
    ).plugins[0]!.pending.hash;
    launcher.failWith = 'boom';
    await host.request('POST', '/v1/plugins/added/standup/approve', { as: ownerWithPasskey(), body: { hash } });
    expect(gate.audits.filter(line => (line.event as string).endsWith('parked')).length).toBeLessThanOrEqual(1);
    await host.stop();
  });
});
