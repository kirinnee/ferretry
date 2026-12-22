/**
 * RENAME THROUGH THE REAL DAEMON (B5-19 S11): `PATCH /v1/projects/:id` is a person's act, so it needs `filesystem.configure`
 * and is written to the audit log. A real `fyd` over a throwaway home, the real Gate and a real paired device (sealed
 * session, no admission stand-in). Own FY_HOME, loopback, port picked by the system, relay off.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { toBase64Url, WebCryptoSessionCrypto } from '@ferretry/kernel/session';
import { ProjectInfoSchema } from '../../contract/index.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';
import { deviceClient } from './support/device.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-12T00:00:00.000Z';
const projectId = '00000000-0000-4000-8000-000000000001';
const deviceId = `fy_device_id_${'a'.repeat(22)}`;
let child: ReturnType<typeof Bun.spawn> | undefined;
let temp: string;
let home: string;
let folder: string;
let url: string;
let admin: string;
let daemonId: string;
let deviceKey: CryptoKey;

beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'projects-rename-sit-'));
  home = path.join(temp, 'fy-home');
  folder = path.join(temp, 'work', 'alpha');
  await mkdir(folder, { recursive: true });
  for (const sub of ['config', 'state/projects', 'state/kernel', 'state/access'])
    await mkdir(path.join(home, sub), { recursive: true });
  const codec = new WebCryptoSessionCrypto();
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  daemonId = (await codec.importDaemonIdentity(pem)).daemonId;
  const device = await codec.generateDeviceKey();
  deviceKey = device.privateKey;
  await Bun.write(
    path.join(home, 'state/kernel/identity.json'),
    JSON.stringify({ schemaVersion: 1, privateKeyPem: pem }),
  );
  await Bun.write(
    path.join(home, 'state/access/devices.json'),
    JSON.stringify({
      format: 1,
      daemonId,
      devices: [
        {
          id: deviceId,
          daemonId,
          name: 'Synthetic use-only device',
          platform: 'browser',
          createdAt: STAMP,
          lastSeenAt: new Date().toISOString(),
          publicKey: toBase64Url(device.publicKeySpki),
          grants: { ...FULL_DEVICE_GRANTS, filesystem: { use: true, configure: false } },
        },
      ],
    }),
  );
  await mkdir(path.join(temp, 'user-home'));
  await Bun.write(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'projects-sit', createdAt: STAMP }),
  );
  await Bun.write(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  await Bun.write(path.join(home, 'config/plugins.yaml'), 'work: on\n');
  await Bun.write(
    path.join(home, 'state/projects/projects.json'),
    JSON.stringify({
      format: 1,
      projects: [
        ProjectInfoSchema.parse({
          id: projectId,
          name: 'alpha',
          path: folder,
          source: 'existing-folder',
          createdAt: STAMP,
          accounts: ['acct-1'],
        }),
      ],
    }),
  );
  // Port 0: the system picks a free port, which is released at once for the daemon to bind.
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  child = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: path.join(temp, 'user-home'),
      FY_HOME: home,
      FY_PORT: String(port),
      LANG: 'C.UTF-8',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
      ...launch.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let logs = '';
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`test daemon exited: ${logs.slice(-2000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`test daemon did not become ready: ${logs.slice(-2000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}, 100_000);

afterAll(async () => {
  if (child !== undefined) {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

const asHost = async (method: string, route: string, body?: unknown) =>
  await fetch(`${url}${route}`, {
    method,
    headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const registry = async () => (await (await asHost('GET', '/v1/projects')).json()) as { id: string; name: string }[];

interface AuditEntry {
  readonly event: string;
  readonly outcome?: string;
  readonly actor?: { readonly kind: string };
  readonly subject?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}
/** The audit write is told after the answer, so a read waits for the record instead of assuming it is there. */
async function auditRecords(event: string, until = 80): Promise<AuditEntry[]> {
  for (let attempt = 0; attempt < until; attempt++) {
    const view = (await (await asHost('GET', '/v1/audit')).json()) as { kept: AuditEntry[]; records: AuditEntry[] };
    const found = [...view.kept, ...view.records].filter(entry => entry.event === event);
    if (found.length > 0) return found;
    await Bun.sleep(50);
  }
  return [];
}

describe('PATCH /v1/projects/:id through the real daemon', () => {
  test('is refused without a credential, and the name does not move', async () => {
    const response = await fetch(`${url}/v1/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'nobody' }),
    });
    expect(response.status).toBe(401);
    expect((await registry())[0]?.name).toBe('alpha');
  });

  test('the real Gate refuses a device that holds filesystem.use but not filesystem.configure, before the name moves', async () => {
    expect((await asHost('PATCH', '/v1/security', { unlockOnOpen: false })).status).toBe(200);
    const device = await deviceClient(url, daemonId, deviceId, deviceKey);
    try {
      const response = await device.request('PATCH', `/v1/projects/${projectId}`, { name: 'by-a-use-only-device' });
      expect(response.status, response.body).toBe(403);
      expect(JSON.parse(response.body ?? '{}').code).toBe('grant_device_not_granted');
    } finally {
      device.close();
    }
    expect((await registry())[0]?.name).toBe('alpha');
  }, 20_000);

  test('a person at the machine renames it: same id, same folder, same accounts, and one audit record', async () => {
    const before = ProjectInfoSchema.parse((await registry())[0]);
    const response = await asHost('PATCH', `/v1/projects/${projectId}`, { name: '  Alpha Prime  ' });
    expect(response.status, await response.clone().text()).toBe(200);
    const after = ProjectInfoSchema.parse(await response.json());
    // The mark (+handle) follows the name, and the old one stays an alias, so a reference written before still finds it.
    const renamed = { ...before, name: 'Alpha Prime', handle: 'alpha-prime', aliases: ['alpha'] };
    expect(before.handle).toBe('alpha');
    expect(after).toEqual(renamed);
    // The registry the other screens read says the same, and the folder on disk was never touched.
    expect(await registry()).toEqual([renamed]);
    expect((await stat(folder)).isDirectory()).toBe(true);
    const records = (await auditRecords('project.renamed')).filter(entry => entry.outcome === 'succeeded');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ event: 'project.renamed', subject: projectId, actor: { kind: 'host' } });
  });

  test('a blank name is 400 and an unknown project is 404: the name stays, and no second rename succeeded', async () => {
    expect((await asHost('PATCH', `/v1/projects/${projectId}`, { name: '   ' })).status).toBe(400);
    expect((await asHost('PATCH', `/v1/projects/${projectId}`, { name: 'ok', path: '/elsewhere' })).status).toBe(400);
    expect((await asHost('PATCH', '/v1/projects/00000000-0000-4000-8000-0000000000ff', { name: 'x' })).status).toBe(
      404,
    );
    expect((await registry())[0]?.name).toBe('Alpha Prime');
    const succeeded = (await auditRecords('project.renamed')).filter(entry => entry.outcome === 'succeeded');
    expect(succeeded).toHaveLength(1);
  });
});
