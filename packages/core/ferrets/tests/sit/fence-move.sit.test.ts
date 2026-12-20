import { afterAll, beforeAll, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { WebCryptoSessionCrypto, toBase64Url } from '@ferretry/kernel/session';
import { FerretRecordSchema } from '../../contract/ids.ts';
import { testDaemon } from '../../../kernel/testing/test-daemon.ts';
import { deviceClient } from '../support/daemon/device-client.ts';

// Real daemon + governed paired device. Every path, identity and byte belongs to this synthetic 0700 box.
const ROOT = resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-11-16T00:00:00.000Z';
const deviceId = `fy_device_id_${'b'.repeat(22)}`;
let box: string, home: string, url: string, daemonId: string, deviceKey: CryptoKey;
let env: Record<string, string>;
let child: ReturnType<typeof Bun.spawn> | undefined;

async function deviceRequest(path: string) {
  const device = await deviceClient(url, daemonId, deviceId, deviceKey);
  try {
    return await device.request('GET', path);
  } finally {
    device.close();
  }
}

async function stop() {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
}

async function boot() {
  // Offline, and gone when this test process is, even if it is killed before afterAll.
  const launch = testDaemon(`${ROOT}/packages/core/kernel/host/fyd.ts`);
  child = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: { ...env, ...launch.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let logs = '',
    ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const bytes of stream) {
      logs += new TextDecoder().decode(bytes);
      ready ||= /\bfyd \S+ ready \(/u.test(logs);
    }
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until && child.exitCode === null) await Bun.sleep(100);
  if (!ready) throw new Error(`synthetic fyd did not start: ${logs.slice(-2000)}`);
  const admin = (await readFile(`${home}/state/gate/admin-token`, 'utf8')).trim();
  const opened = await fetch(`${url}/v1/security`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ unlockOnOpen: false }),
  });
  expect(opened.status).toBe(200);
}

beforeAll(async () => {
  box = await mkdtemp(`${tmpdir()}/pf2-`);
  home = `${box}/fy`;
  for (const folder of ['user', 'work', 'fy/config', 'fy/state/kernel', 'fy/state/access'])
    await mkdir(`${box}/${folder}`, { recursive: true, mode: 0o700 });
  const codec = new WebCryptoSessionCrypto();
  const privateKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  daemonId = (await codec.importDaemonIdentity(privateKeyPem)).daemonId;
  const device = await codec.generateDeviceKey();
  deviceKey = device.privateKey;
  await writeFile(`${home}/state/kernel/identity.json`, JSON.stringify({ schemaVersion: 1, privateKeyPem }), {
    mode: 0o600,
  });
  await writeFile(
    `${home}/state/access/devices.json`,
    JSON.stringify({
      format: 1,
      daemonId,
      devices: [
        {
          id: deviceId,
          daemonId,
          name: 'FAKE-PF2 device',
          platform: 'browser',
          createdAt: STAMP,
          lastSeenAt: new Date().toISOString(),
          publicKey: toBase64Url(device.publicKeySpki),
          grants: FULL_DEVICE_GRANTS,
        },
      ],
    }),
    { mode: 0o600 },
  );
  await writeFile(`${home}/home.json`, JSON.stringify({ format: 1, createdBy: 'FAKE-PF2', createdAt: STAMP }));
  await writeFile(`${home}/config/limits.yaml`, 'enabled: false\n');
  for (const id of ['f1', 'f2', 'f3']) {
    await mkdir(`${home}/state/ferrets/${id}`, { recursive: true, mode: 0o700 });
    await mkdir(`${home}/state/ferrets/sessions/${id}/media`, { recursive: true, mode: 0o700 });
    await writeFile(
      `${home}/state/ferrets/${id}/ferret.json`,
      JSON.stringify(
        FerretRecordSchema.parse({
          format: 1,
          id,
          name: `FAKE-PF2-${id}`,
          role: 'lead',
          mode: 'interactive',
          harness: 'codex',
          runner: 'tmux',
          folder: `${box}/work`,
          state: 'stopped',
          birth: 'person',
          createdAt: STAMP,
          stateAt: STAMP,
        }),
      ),
      { mode: 0o600 },
    );
  }
  await writeFile(`${home}/state/ferrets/sessions/f1/environment.json`, JSON.stringify({ FAKE: 'FAKE-PF2-SIT' }), {
    mode: 0o600,
  });
  await writeFile(`${home}/state/ferrets/sessions/f1/report.txt`, 'FAKE-PF2-SIT');
  await writeFile(`${home}/state/ferrets/sessions/f3/environment.json`, '{"FAKE":"FAKE-PF2-OUTSIDE"}', { mode: 0o600 });
  await writeFile(`${home}/state/ferrets/sessions/f3/report.txt`, 'FAKE-PF2-OUTSIDE');
  await writeFile(`${home}/state/ferrets/sessions/f2/media/control.txt`, 'FAKE-public-control');
  await writeFile(`${box}/work/control.txt`, 'FAKE-work-control');
  // Port 0: the system picks a free port, which is released at once for the daemon to bind.
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  env = {
    PATH: process.env.PATH ?? '',
    HOME: `${box}/user`,
    FY_HOME: home,
    TMPDIR: box,
    FY_PORT: String(port),
    FY_URL: url,
    LANG: 'C.UTF-8',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: '3600',
  };
  await boot();
}, 100_000);

afterAll(async () => {
  await stop();
  if (box !== undefined) await rm(box, { recursive: true, force: true });
  if (home !== undefined) await rm(`${home}-worktrees`, { recursive: true, force: true });
});

test('SEC-PF2 brittanie move into media stays refused across index renewal and a real daemon restart', async () => {
  const read = async (path: string) =>
    await deviceRequest(`/v1/ferrets/f2/fs/file?scope=media&path=${encodeURIComponent(path)}`);
  const control = await read('control.txt');
  expect(control.status, control.body).toBe(200);
  expect(control.body).toContain('FAKE-public-control');
  const moved = Bun.spawn(
    ['mv', `${home}/state/ferrets/sessions/f1`, `${home}/state/ferrets/sessions/f2/media/moved`],
    {
      env,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  );
  expect(await moved.exited).toBe(0);
  const refused = async () => {
    const answer = await read('moved/report.txt');
    expect(answer.body).not.toContain('FAKE-PF2-SIT');
    expect(answer.status === 403 || JSON.parse(answer.body ?? '{}').denied === true, answer.body).toBe(true);
  };
  await refused();
  await Bun.sleep(5100);
  await refused();
  await stop();
  await boot();
  await refused();
  expect((await read('control.txt')).body).toContain('FAKE-public-control');
}, 120_000);

test('SEC-PF2 real copies into media and an owner work root never serve an unnamed fake key raw', async () => {
  const fake = '0123456789abcdefABCDEF9876543210azQWERTYuiopASDFGHjklZXCVBNm';
  const source = `${box}/fake-key.txt`;
  await writeFile(source, `public before\n${fake}\npublic after`, { mode: 0o600 });
  const control = await deviceRequest('/v1/ferrets/f2/fs/file?path=control.txt');
  expect(control.status, control.body).toBe(200);
  expect(control.body).toContain('FAKE-work-control');
  for (const destination of [`${home}/state/ferrets/sessions/f2/media`, `${box}/work`]) {
    const copy = Bun.spawn(['cp', source, `${destination}/copied.png`], { env, stdout: 'ignore', stderr: 'pipe' });
    expect(await copy.exited).toBe(0);
    const scope = destination.endsWith('/media') ? 'scope=media&' : '';
    for (const format of ['', '&format=base64']) {
      const answer = await deviceRequest(`/v1/ferrets/f2/fs/file?${scope}path=copied.png${format}`);
      expect(answer.status, answer.body).toBe(200);
      const body = JSON.parse(answer.body ?? '{}') as { content?: string; base64?: string; redacted?: boolean };
      expect(body.redacted).toBe(true);
      const text = body.base64 === undefined ? body.content : Buffer.from(body.base64, 'base64').toString('utf8');
      expect(text).not.toContain(fake);
      expect(text).toContain('public after');
    }
  }
  const media = await deviceRequest('/v1/ferrets/f2/fs/media?name=copied.png');
  expect(media.status, media.body).toBe(403);
  expect(media.body).not.toContain(fake);
}, 30_000);

test('SEC-PF2 a governed person cannot read a private session moved outside the home into work', async () => {
  const control = await deviceRequest('/v1/ferrets/f2/fs/file?path=control.txt');
  expect(control.status, control.body).toBe(200);
  const moved = Bun.spawn(['mv', `${home}/state/ferrets/sessions/f3`, `${box}/work/moved-private`], {
    env,
    stdout: 'ignore',
    stderr: 'pipe',
  });
  expect(await moved.exited).toBe(0);
  const refused = async () => {
    const answer = await deviceRequest('/v1/ferrets/f2/fs/file?path=moved-private/report.txt');
    expect(answer.body).not.toContain('FAKE-PF2-OUTSIDE');
    expect(answer.status === 403 || JSON.parse(answer.body ?? '{}').denied === true, answer.body).toBe(true);
  };
  await refused();
  await Bun.sleep(5100);
  await refused();
  await stop();
  await boot();
  await refused();
  expect((await deviceRequest('/v1/ferrets/f2/fs/file?path=control.txt')).body).toContain('FAKE-work-control');
}, 120_000);
