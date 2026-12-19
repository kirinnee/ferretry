import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { WebCryptoSessionCrypto, toBase64Url } from '@ferretry/kernel/session';
import { FerretRecordSchema } from '../../../../../contract/ids.ts';
import { testDaemon } from '../../../../../../kernel/testing/test-daemon.ts';
import { deviceClient } from '../../../../support/daemon/device-client.ts';

/**
 * THE FILES VIEW, END TO END: what a paired device receives for a file that holds credentials.
 *
 * The owner's preview showed `aws_access_key_id = AKIA…` and `DB_PASSWORD="…"` raw in a ferret's Files panel while
 * every unit test of the masker passed, because those tests only ever handed the masker 32+ character runs. This test
 * goes through nothing but the real thing: a REAL `fyd` on its own FY_HOME (offline, loopback, port 0, relay off), a
 * real paired device over the production sealed session, and the very routes the Files panel calls
 * (`packages/core/ferrets/app/features/files/files-api.ts`). It asserts on the WHOLE response — status, JSON, every field
 * — so no probe value can leave by a field nobody thought to check.
 *
 * Routes covered (every route that returns a working-tree byte): `fs` (listing), `fs/changes`, `fs/file` (text,
 * `format=base64`, `rev=head`, `scope=media`), `fs/diff`, and `fs/media` (raw bytes, refused when a value is held).
 *
 * FAKE values only. They are never printed: a failure names the route and the probe, never the value.
 */

setDefaultTimeout(150_000);

const ROOT = resolve(import.meta.dir, '../../../../../../../..');
const STAMP = '2026-12-12T00:00:00.000Z';
const FERRET = 'fmask1';
const deviceId = `fy_device_id_${'m'.repeat(22)}`;

// FAKE, shaped exactly like the live probe: an AWS access key id (AKIA + 16 base32) and a 24-character random password.
const AKIA_SIMPLE = 'AKIAABCDEFGHIJKLMNOP';
const AKIA_RANDOM = 'AKIAQ3EGRLX7M2W5ZT4N';
const PASSWORD = 'q7Rk2Lm9Xw4Tz8Bn3Vc6Hy1P';
const DB_PASSWORD = 'bCb0gAexaAGUlQw5fMh9cJ8I';
const SECRET_KEY = 'Zt5yWq8Lr3Np6Xk1Mv4Bh7Gd';

// The second round: a .netrc, the short `PASS` key names and a PEM private key whose last line is short.
const NETRC_PASSWORD = 's3cretPassw0rd99';
// A multi-line .netrc: the `password` line holds neither `machine` nor `login`, and the diff reads one line at a time.
const NETRC_MULTI_PASSWORD = 'Zq4Lm8Xv2Rt6Wk9Y';
const DB_PASS = 'm4Hq8Zx2Nc7Vb5Lk';
const PEM_BODY = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW';
const PEM_LAST = 'QyNTUxOQAAACDx';

const PROBES = {
  AKIA_SIMPLE,
  AKIA_RANDOM,
  PASSWORD,
  DB_PASSWORD,
  SECRET_KEY,
  NETRC_PASSWORD,
  NETRC_MULTI_PASSWORD,
  DB_PASS,
  PEM_BODY,
  PEM_LAST,
} as const;

const NETRC = `machine github.com login kirin password ${NETRC_PASSWORD}\n`;
const NETRC_MULTI = `machine github.com\n  login kirin\n  password ${NETRC_MULTI_PASSWORD}\n`;
const PASS_ENV = `DB_PASS=${DB_PASS}\nPORT=8080\n`;
const PEM = `-----BEGIN OPENSSH PRIVATE KEY-----\n${PEM_BODY}\n${PEM_LAST}\n-----END OPENSSH PRIVATE KEY-----\n`;
// Nearly a mebibyte on one line (a diff side may hold at most one): the worst case for the net (it once held the daemon for ~14 s).
const HOSTILE = 'password='.repeat(Math.ceil((900 * 1024) / 9)).slice(0, 900 * 1024);

const INI = `[default]\naws_access_key_id = ${AKIA_RANDOM}\npassword = ${PASSWORD}\nregion = us-east-1\n`;
const ENV = `AWS_ACCESS_KEY_ID=${AKIA_SIMPLE}\nDB_PASSWORD="${DB_PASSWORD}"\nexport SECRET_KEY=${SECRET_KEY}\nPORT=8080\n`;

let box: string, home: string, work: string, url: string, daemonId: string, deviceKey: CryptoKey;
let env: Record<string, string>;
let child: ReturnType<typeof Bun.spawn> | undefined;

async function get(path: string): Promise<{ status: number; body: string; whole: string }> {
  const device = await deviceClient(url, daemonId, deviceId, deviceKey);
  try {
    const answer = await device.request('GET', path);
    return { status: answer.status ?? 0, body: answer.body ?? '', whole: JSON.stringify(answer) };
  } finally {
    device.close();
  }
}

/** Every probe value that appears in `bytes`, in any of the shapes a client could decode it from. Names only. */
function leaked(bytes: string): string[] {
  const views = [bytes];
  // A base64 body carries the file in another coat: decode every base64-looking string too.
  for (const [, encoded] of bytes.matchAll(/"base64":"([A-Za-z0-9+/=]+)"/gu))
    views.push(Buffer.from(encoded ?? '', 'base64').toString('utf8'));
  return Object.entries(PROBES)
    .filter(([, value]) => views.some(view => view.includes(value)))
    .map(([name]) => name);
}

function git(...args: string[]): void {
  const run = Bun.spawnSync(['git', ...args], { cwd: work, env, stdout: 'ignore', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr.toString().slice(0, 400)}`);
}

async function boot(): Promise<void> {
  const launch = testDaemon(`${ROOT}/packages/core/kernel/host/fyd.ts`);
  child = Bun.spawn([...launch.cmd], { cwd: ROOT, env: { ...env, ...launch.env }, stdout: 'pipe', stderr: 'pipe' });
  let logs = '';
  let ready = false;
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
  box = await mkdtemp(join(tmpdir(), 'fmask-'));
  home = `${box}/fy`;
  work = `${box}/work`;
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
          name: 'FAKE files-mask device',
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
  await writeFile(`${home}/home.json`, JSON.stringify({ format: 1, createdBy: 'FAKE-files-mask', createdAt: STAMP }));
  await writeFile(`${home}/config/limits.yaml`, 'enabled: false\n');
  await mkdir(`${home}/state/ferrets/${FERRET}`, { recursive: true, mode: 0o700 });
  await mkdir(`${home}/state/ferrets/sessions/${FERRET}/media`, { recursive: true, mode: 0o700 });
  await writeFile(
    `${home}/state/ferrets/${FERRET}/ferret.json`,
    JSON.stringify(
      FerretRecordSchema.parse({
        format: 1,
        id: FERRET,
        name: 'FAKE files-mask ferret',
        role: 'lead',
        mode: 'interactive',
        harness: 'codex',
        runner: 'tmux',
        folder: work,
        state: 'stopped',
        birth: 'person',
        createdAt: STAMP,
        stateAt: STAMP,
      }),
    ),
    { mode: 0o600 },
  );
  // The project folder, a git repository: one file committed with the probe (read with rev=head), one tracked file
  // that gains the probe in the working tree (read as a diff), and the two untracked probe files of the live report.
  env = {
    PATH: process.env.PATH ?? '',
    HOME: `${box}/user`,
    FY_HOME: home,
    TMPDIR: box,
    LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'FAKE',
    GIT_AUTHOR_EMAIL: 'fake@example.invalid',
    GIT_COMMITTER_NAME: 'FAKE',
    GIT_COMMITTER_EMAIL: 'fake@example.invalid',
  };
  git('init', '-q', '-b', 'main');
  await writeFile(`${work}/committed.cfg`, INI);
  await writeFile(`${work}/tracked.conf`, 'region = us-east-1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'fake');
  await writeFile(`${work}/tracked.conf`, `region = us-east-1\n${ENV}${NETRC_MULTI}`);
  await writeFile(`${work}/hostile.conf`, 'region = us-east-1\n');
  git('add', 'hostile.conf');
  git('commit', '-q', '-m', 'fake hostile');
  await writeFile(`${work}/hostile.conf`, `region = us-east-1\n${HOSTILE}\n`);
  await writeFile(`${work}/fy-mask-probe.netrc`, NETRC);
  await writeFile(`${work}/fy-mask-probe-multi.netrc`, NETRC_MULTI);
  await writeFile(`${work}/fy-mask-probe.pass.env`, PASS_ENV);
  await writeFile(`${work}/fy-mask-probe-key-backup.txt`, PEM);
  await writeFile(`${work}/fy-mask-probe.ini`, INI);
  await writeFile(`${work}/fy-mask-probe.env`, ENV);
  await writeFile(`${work}/control.txt`, 'FAKE-files-mask-control\n');
  await writeFile(`${home}/state/ferrets/sessions/${FERRET}/media/probe.txt`, ENV);
  await copyFile(`${work}/fy-mask-probe.env`, `${home}/state/ferrets/sessions/${FERRET}/media/probe.png`);
  // Port 0: the system picks a free port, released at once for the daemon to bind.
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  env = {
    ...env,
    FY_PORT: String(port),
    FY_URL: url,
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: '3600',
  };
  await boot();
}, 120_000);

afterAll(async () => {
  if (child !== undefined) {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
  if (box !== undefined) await rm(box, { recursive: true, force: true });
});

const base = `/v1/ferrets/${FERRET}`;
const q = encodeURIComponent;

test('the control file is served as it is (the rig reaches the real route)', async () => {
  const answer = await get(`${base}/fs/file?path=control.txt`);
  expect(answer.status, answer.body.slice(0, 300)).toBe(200);
  expect(answer.body).toContain('FAKE-files-mask-control');
});

for (const [label, path] of [
  ['the live probe .ini', 'fy-mask-probe.ini'],
  ['the live probe .env', 'fy-mask-probe.env'],
] as const)
  for (const [form, suffix] of [
    ['text', ''],
    ['base64', '&format=base64'],
  ] as const)
    test(`fs/file shows ${label} (${form}) masked, with the masked banner`, async () => {
      const answer = await get(`${base}/fs/file?path=${q(path)}${suffix}`);
      expect(leaked(answer.whole)).toEqual([]);
      expect(answer.status).toBe(200);
      const body = JSON.parse(answer.body) as { redacted?: boolean; content?: string; base64?: string };
      expect(body.redacted).toBe(true);
      // Masked in place, not withheld: the reader still sees the keys and the lines that hold no value.
      const shown = body.content ?? Buffer.from(body.base64 ?? '', 'base64').toString('utf8');
      expect(shown).toMatch(/AWS_ACCESS_KEY_ID|aws_access_key_id/u);
      expect(shown).toMatch(/PORT=8080|region = us-east-1/u);
    });

test('fs/file?rev=head shows a committed probe masked', async () => {
  const answer = await get(`${base}/fs/file?path=committed.cfg&rev=head`);
  expect(leaked(answer.whole)).toEqual([]);
  expect(answer.status).toBe(200);
  expect((JSON.parse(answer.body) as { redacted?: boolean }).redacted).toBe(true);
});

test('fs/file?scope=media shows a media probe masked', async () => {
  for (const name of ['probe.txt', 'probe.png']) {
    const answer = await get(`${base}/fs/file?scope=media&path=${q(name)}`);
    expect(leaked(answer.whole)).toEqual([]);
    expect([200, 403]).toContain(answer.status);
  }
});

test('fs/media refuses a media file that holds a credential', async () => {
  const answer = await get(`${base}/fs/media?name=probe.png`);
  expect(leaked(answer.whole)).toEqual([]);
  expect(answer.status).toBe(403);
});

test('fs/diff shows the added probe lines masked', async () => {
  const answer = await get(`${base}/fs/diff?path=tracked.conf`);
  expect(leaked(answer.whole)).toEqual([]);
  expect(answer.status).toBe(200);
  expect(answer.body).toContain('+DB_PASSWORD=');
});

test('fs/diff shows a multi-line .netrc masked, its machine and login still readable', async () => {
  const answer = await get(`${base}/fs/diff?path=tracked.conf`);
  expect(leaked(answer.whole)).toEqual([]);
  expect(answer.status).toBe(200);
  expect(answer.body).toContain('+machine github.com');
  expect(answer.body).toContain('login kirin');
});

test('the listing and the change list carry names, never a probe value', async () => {
  for (const path of [`${base}/fs`, `${base}/fs/changes`]) {
    const answer = await get(path);
    expect(answer.status).toBe(200);
    expect(leaked(answer.whole)).toEqual([]);
  }
});

for (const [label, path] of [
  ['a .netrc', 'fy-mask-probe.netrc'],
  ['a multi-line .netrc', 'fy-mask-probe-multi.netrc'],
  ['a .env with DB_PASS', 'fy-mask-probe.pass.env'],
  ['a PEM private key', 'fy-mask-probe-key-backup.txt'],
] as const)
  for (const [form, suffix] of [
    ['text', ''],
    ['base64', '&format=base64'],
  ] as const)
    test(`fs/file shows ${label} (${form}) masked`, async () => {
      const answer = await get(`${base}/fs/file?path=${q(path)}${suffix}`);
      expect(leaked(answer.whole)).toEqual([]);
      expect(answer.status, answer.body.slice(0, 200)).toBe(200);
      expect((JSON.parse(answer.body) as { redacted?: boolean }).redacted).toBe(true);
    });

test('fs/diff of a 900 KiB `password=` line answers and holds no value', async () => {
  const answer = await get(`${base}/fs/diff?path=hostile.conf`);
  expect(leaked(answer.whole)).toEqual([]);
  expect(answer.status).toBe(200);
});

test('fs/file of a 900 KiB `password=` line answers', async () => {
  const answer = await get(`${base}/fs/file?path=hostile.conf`);
  expect(answer.status).toBe(200);
});
