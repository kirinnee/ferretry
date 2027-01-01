import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebCryptoSessionCrypto } from '@ferretry/kernel/session';
import { NO_DEVICE_GRANTS } from '../../../core/gate/contract/policy.ts';
import { startLocalRelay, type LocalRelay } from '../../../../scripts/test/local-relay/index.ts';
import { ownerPasskey } from '../../../plugins/remotes/tests/support/owner-passkey.ts';
import { runs } from '../../../plugins/remotes/tests/support/real-command-worker.ts';
import { pairedDevice, type PairedDevice } from './support/paired-device.ts';
import { bootRealDaemon, FY_COMMAND, type RealDaemon } from './support/real-daemon.ts';

/**
 * COMMANDS ON A WORKER COMPUTER, WHOLE: the real daemon with every plugin, a relay on loopback it dials, the worker's own program as a process, a
 * person's paired device with a passkey in software, and the real `fy` as the ferret types it. Every name is made up.
 */
setDefaultTimeout(120_000);

const LEAD = 'mleadaaa-0000000a';
const HELPER = 'mhelpera-0000000b';
const STRANGER = 'mstrange-0000000c';
const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const AGENT = join(import.meta.dir, '../../../plugins/remotes/agent');
const PRELOAD = join(import.meta.dir, '../../../plugins/remotes/tests/support/relay-preload.ts');

let relay: LocalRelay;
let daemon: RealDaemon;
let phone: PairedDevice;
let passkey: Awaited<ReturnType<typeof ownerPasskey>>;
let worker: ReturnType<typeof Bun.spawn> | undefined;
let root = '';
let said = '';

const until = async (what: string, holds: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await holds()) return;
    await Bun.sleep(100);
  }
  throw new Error(
    `never came: ${what}; the worker said: ${said.slice(-1_500)}; the daemon: ${await daemon.warnings()}`,
  );
};
const person = async (method: string, path: string, body?: unknown) => {
  const answer = await phone.call(daemon, method, path, body);
  if (answer.status !== 200)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
  return JSON.parse(answer.text);
};
interface Asked {
  readonly ask: string;
  readonly ferret: string;
  readonly minutes: number;
  readonly why: string;
}
const view = async (): Promise<{ asks: Asked[]; workers: unknown[] }> => await person('GET', '/v1/worker-access');

/** The person's press: what the worker says of itself, signed as it is shown, and the worker's own word on it. */
const sayYes = async (signer = passkey) => {
  const [ask] = (await view()).asks;
  if (ask === undefined) throw new Error('nothing is asked');
  const press = crypto.randomUUID().replaceAll('-', '');
  const drawn = await person('POST', `/v1/worker-access/asks/${ask.ask}/press`, { press });
  const { id, name, user, reaches } = drawn.worker;
  const proof = await signer.sign({
    for: 'run',
    worker: id,
    number: drawn.number,
    name,
    user,
    reaches,
    ferret: ask.ferret,
    minutes: ask.minutes,
    why: ask.why,
  });
  return await person('POST', `/v1/worker-access/asks/${ask.ask}/answer`, {
    say: 'yes',
    press,
    minutes: ask.minutes,
    proof,
  });
};
const ask = async (ferret = LEAD) =>
  await daemon.fy(ferret, ['remote', 'ask', 'office-box', '--for', '4h', '--why', 'Read why it is slow.']);
const remote = async (ferret: string, ...command: string[]) =>
  await daemon.fy(ferret, ['remote', 'run', 'office-box', '--', ...command]);
const inHome = (name: string) => join(root, name);
const pidIn = async (name: string): Promise<number> => {
  await until(
    `${name} written`,
    async () => existsSync(inHome(name)) && (await readFile(inHome(name), 'utf8')).trim() !== '',
  );
  return Number(await readFile(inHome(name), 'utf8'));
};

beforeAll(async () => {
  const { saveIdentity, prepareDirectory } = await import(`${AGENT}/key-file.ts`);
  const { addYesKey } = await import(`${AGENT}/commands/owner.ts`);
  const { toBase64Url, generateDeviceKey } = await import(`${AGENT}/device-key.ts`);
  root = await mkdtemp(join(tmpdir(), 'fyw-real-'));
  relay = startLocalRelay();
  phone = await pairedDevice();
  passkey = await ownerPasskey();
  const key = await generateDeviceKey(crypto.subtle, new WebCryptoSessionCrypto());
  const devices = JSON.parse(phone.seed['state/access/devices.json'] as string);
  const at = new Date().toISOString();
  devices.devices.push({
    id: WORKER,
    daemonId: devices.daemonId,
    name: 'office-box',
    platform: 'worker',
    createdAt: at,
    lastSeenAt: at,
    publicKey: key.publicKey,
    grants: NO_DEVICE_GRANTS,
  });
  daemon = await bootRealDaemon(
    [
      { id: LEAD, mode: 'interactive' },
      { id: HELPER, mode: 'auto', parent: LEAD },
      { id: STRANGER, mode: 'interactive' },
    ],
    {
      ...phone.seed,
      'state/access/devices.json': JSON.stringify(devices),
      'config/connections.yaml': `direct:\n  host: 127.0.0.1\n  port: 0\nrelay:\n  - url: ${relay.url}\n    enabled: true\n    reconnectSeconds: 2\n`,
    },
  );
  const off = await daemon.call('PATCH', '/v1/security', { unlockOnOpen: false });
  if (off.status !== 200) throw new Error(`the unlock could not be turned off: ${off.text}`);
  const file = JSON.parse((await daemon.call('GET', '/v1/config/file?path=connections.yaml')).text);
  if (file.state === 'pending')
    await daemon.call('POST', '/v1/config/confirm', { path: 'connections.yaml', etag: file.etag });
  await until('the daemon on the relay', () => relay.open().daemon > 0);

  const keys = join(root, 'keys');
  prepareDirectory(keys);
  saveIdentity(keys, {
    version: 1,
    daemonId: devices.daemonId,
    deviceId: WORKER,
    daemonName: 'workstation',
    publicKey: key.publicKey,
    privateKey: key.privateKey,
    appSession: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    registeredAt: at,
  });
  addYesKey(passkey.key, { directory: keys });
  worker = Bun.spawn([process.execPath, '--preload', PRELOAD, join(AGENT, 'main.ts'), 'run', '--offer', 'terminal'], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: root,
      FYW_HOME: keys,
      FYW_NAME: 'office-box',
      FYW_TEST_RELAY_PORT: new URL(relay.url).port,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  for (const stream of [worker.stdout, worker.stderr] as ReadableStream<Uint8Array>[])
    void (async () => {
      for await (const chunk of stream) said += new TextDecoder().decode(chunk);
    })();
  await until('the worker', async () => (await view()).workers.length === 1);
});
afterAll(async () => {
  worker?.kill('SIGTERM');
  await worker?.exited;
  await daemon?.dispose();
  relay?.stop();
  await rm(root, { recursive: true, force: true });
});

describe('a ferret, a person and a worker computer', () => {
  test('before the yes nothing runs; the ferret is told how to ask', async () => {
    const mine = await daemon.fy(LEAD, ['remote', 'mine']);
    expect([mine.code, mine.out]).toEqual([0, expect.stringContaining('you: not asked')]);
    const refused = await remote(LEAD, 'touch', 'never');
    expect(refused.code).toBe(125);
    expect(refused.err).toContain('Nothing ran on office-box');
    expect(refused.err).toContain('fy remote ask office-box');
    expect(existsSync(inHome('never'))).toBe(false);
  });

  test('one question waits; a passkey the worker does not know, and the machine’s own token, allow nothing', async () => {
    const asked = await ask();
    expect([asked.code, asked.out]).toEqual([0, expect.stringContaining('You are told when they have answered')]);
    await ask();
    const { asks } = await view();
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ ferret: LEAD, connected: true, minutes: 240, why: 'Read why it is slow.' });
    expect(await sayYes(await ownerPasskey())).toMatchObject({ kind: 'refused' });
    const press = 'hostpress0000000';
    const proof = { clientDataJSON: 'AA', authenticatorData: 'AA', signature: 'AA' };
    const host = await daemon.call('POST', `/v1/worker-access/asks/${asks[0]?.ask}/answer`, {
      say: 'yes',
      press,
      minutes: 240,
      proof,
    });
    expect(host.text).not.toContain('allowed');
    expect((await remote(LEAD, 'touch', 'never')).code).toBe(125);
    expect(existsSync(inHome('never'))).toBe(false);
  });

  test('after the yes the ferret and its helper run commands there, and nobody else', async () => {
    expect(await sayYes()).toMatchObject({ kind: 'allowed' });
    const ran = await remote(LEAD, 'sh', '-c', 'echo one; echo two >&2; exit 3');
    expect(ran.code).toBe(3);
    expect(ran.out).toContain('office-box printed this');
    expect(ran.out).toContain('\n> one\n');
    expect(ran.err).toContain("> two\n[fy] office-box: exit 3, the command's own.");
    expect((await remote(HELPER, 'true')).code).toBe(0);
    expect((await remote(STRANGER, 'true')).code).toBe(125);
    const json = await daemon.fy(LEAD, ['remote', 'run', 'office-box', '--json', '--', 'printf', '\\377\\000']);
    expect(json.json).toMatchObject({ stdout: { b64: '/wA=' }, code: 0, codeIs: 'the command' });
    // What a ferret may not read: the list of every command, which a person reads.
    const list = await person('GET', `/v1/worker-access/workers/${WORKER}/commands`);
    expect(list.rows.map((row: { ferret: string }) => row.ferret)).toEqual([LEAD, HELPER, LEAD]);
    const closed = await daemon.run(LEAD, [...FY_COMMAND, 'daemon', 'audit', '--json'], root);
    expect(`${closed.out}${closed.err}`).not.toContain('echo one');
  });

  test('a command with a place for a stored secret is not sent', async () => {
    const refused = await remote(LEAD, 'echo', '${secret:DB_PASSWORD}');
    expect(refused.code).toBe(125);
    expect(refused.err).toContain('secret');
  });

  /** `fy remote run` as a process of its own, so it can be ended. */
  const long = (name: string, ...options: string[]) =>
    Bun.spawn(
      [...FY_COMMAND, 'remote', 'run', 'office-box', ...options, '--', 'sh', '-c', `echo $$ > ${name}; exec sleep 300`],
      {
        env: {
          PATH: process.env.PATH ?? '',
          HOME: root,
          FY_HOME: daemon.home,
          FY_SESSION_ID: LEAD,
          FY_SESSION_TOKEN: daemon.tokenOf(LEAD),
        },
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'pipe',
      },
    );

  test('fy told to stop ends the command there at once; fy killed hard ends it after 30 seconds', async () => {
    const soft = long('soft');
    const first = await pidIn('soft');
    soft.kill('SIGINT');
    await until('the first one gone', () => !runs(first), 10_000);
    await soft.exited;
    const hard = long('hard');
    const kept = long('kept', '--keep');
    const [second, third] = [await pidIn('hard'), await pidIn('kept')];
    hard.kill('SIGKILL');
    kept.kill('SIGKILL');
    // Not at once: a reader whose network blinked comes back.
    await Bun.sleep(15_000);
    expect(runs(second)).toBe(true);
    await until('the second one gone', () => !runs(second), 30_000);
    expect(runs(third)).toBe(true);
    const mine = await daemon.fy(LEAD, ['remote', 'mine', '--json']);
    const still = (mine.json as { runs: { run: string; over: boolean }[] }).runs.find(each => !each.over);
    await daemon.fy(LEAD, ['remote', 'stop', still?.run ?? '']);
    await until('the kept one gone', () => !runs(third), 10_000);
  });

  test('the person ends it: what runs ends, and the next command is refused', async () => {
    const running = long('last');
    const pid = await pidIn('last');
    await person('DELETE', `/v1/worker-access/grants/${WORKER}/${LEAD}`);
    await until('it is gone', () => !runs(pid), 10_000);
    expect(await running.exited).not.toBe(0);
    expect(await new Response(running.stderr).text()).toContain('The owner ended it.');
    expect((await remote(LEAD, 'true')).code).toBe(125);
  });

  test('a No is told, and the person is not asked again at once', async () => {
    await ask(STRANGER);
    const [open] = (await view()).asks;
    expect(await person('POST', `/v1/worker-access/asks/${open?.ask}/answer`, { say: 'no' })).toEqual({ kind: 'no' });
    const again = await ask(STRANGER);
    expect([again.code, again.err]).toEqual([1, expect.stringContaining('said no')]);
    expect((await view()).asks).toEqual([]);
  });
});
