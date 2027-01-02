import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { startLocalRelay } from '../../../../../scripts/test/local-relay/index.ts';
import { NO_DEVICE_GRANTS } from '../../../../core/gate/contract/policy.ts';
import { addYesKey } from '../../../../plugins/remotes/agent/commands/owner.ts';
import { prepareDirectory, saveIdentity } from '../../../../plugins/remotes/agent/key-file.ts';
import { ownerPasskey } from '../../../../plugins/remotes/tests/support/owner-passkey.ts';
import { pairedDevice } from './paired-device.ts';
import { bootRealDaemon, FY_COMMAND } from './real-daemon.ts';

export { runs } from '../../../../plugins/remotes/tests/support/real-command-worker.ts';

/**
 * A WORKER COMPUTER, WHOLE: the real daemon with every plugin, a relay on loopback it dials, the worker's own program as a process, and a
 * person's paired device with a passkey in software. Every name is made up.
 */
export const LEAD = 'mleadaaa-0000000a';
export const HELPER = 'mhelpera-0000000b';
export const STRANGER = 'mstrange-0000000c';
export const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const AGENT = join(import.meta.dir, '../../../../plugins/remotes/agent');
const PRELOAD = join(import.meta.dir, '../../../../plugins/remotes/tests/support/relay-preload.ts');

interface Asked {
  readonly ask: string;
  readonly ferret: string;
  readonly minutes: number;
  readonly why: string;
}

export type WorkerComputer = Awaited<ReturnType<typeof workerComputer>>;

/** `environment`: what the worker's program is started with besides. */
export async function workerComputer(environment: Readonly<Record<string, string>> = {}) {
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
  const root = await mkdtemp(join(tmpdir(), 'fyw-real-'));
  const relay = startLocalRelay();
  const phone = await pairedDevice();
  const passkey = await ownerPasskey();
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  const b64 = (bytes: ArrayBuffer): string => Buffer.from(bytes).toString('base64url');
  const key = {
    publicKey: b64(await crypto.subtle.exportKey('spki', pair.publicKey)),
    privateKey: b64(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
  };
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
  const daemon = await bootRealDaemon(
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
    // The daemon of an install finds the `fy` beside it; one that runs from source finds this.
    { programs: { fy: `#!/bin/sh\nexec ${FY_COMMAND.map(word => `'${word}'`).join(' ')} "$@"\n` } },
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
    appSession: b64(crypto.getRandomValues(new Uint8Array(16)).buffer),
    registeredAt: at,
  });
  addYesKey(passkey.key, { directory: keys });
  const worker = Bun.spawn(
    [process.execPath, '--preload', PRELOAD, join(AGENT, 'main.ts'), 'run', '--offer', 'terminal'],
    {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        FYW_HOME: keys,
        // Not the name it was added under: every line below still calls it, and finds it by, that one.
        FYW_NAME: 'build-07',
        FYW_TEST_RELAY_PORT: new URL(relay.url).port,
        ...environment,
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  for (const stream of [worker.stdout, worker.stderr] as ReadableStream<Uint8Array>[])
    void (async () => {
      for await (const chunk of stream) said += new TextDecoder().decode(chunk);
    })();
  const person = async (method: string, path: string, body?: unknown) => {
    const answer = await phone.call(daemon, method, path, body);
    if (answer.status !== 200)
      throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
    return JSON.parse(answer.text);
  };
  const view = async (): Promise<{ asks: Asked[]; workers: unknown[] }> => await person('GET', '/v1/worker-access');
  await until('the worker', async () => (await view()).workers.length === 1);

  /** The person's press: what the worker says of itself, signed as it is shown, and the worker's own word on it. */
  const sayYes = async (signer = passkey, allows?: readonly string[]) => {
    const [ask] = (await view()).asks;
    if (ask === undefined) throw new Error('nothing is asked');
    const press = crypto.randomUUID().replaceAll('-', '');
    const drawn = await person('POST', `/v1/worker-access/asks/${ask.ask}/press`, { press });
    const { id, name, user, reaches } = drawn.worker;
    const words = { worker: id, number: drawn.number, name, user, reaches };
    const asked = { ferret: ask.ferret, minutes: ask.minutes, why: ask.why };
    const proof = await signer.sign(
      (allows === undefined
        ? { for: 'run', ...words, ...asked }
        : { for: 'use', ...words, ...asked, allows }) as Parameters<typeof signer.sign>[0],
    );
    return await person('POST', `/v1/worker-access/asks/${ask.ask}/answer`, {
      say: 'yes',
      press,
      minutes: ask.minutes,
      proof,
      ...(allows === undefined ? {} : { allows }),
    });
  };
  const inHome = (name: string) => join(root, name);
  return {
    daemon,
    root,
    worker,
    passkey,
    until,
    person,
    view,
    sayYes,
    inHome,
    ask: async (ferret = LEAD) =>
      await daemon.fy(ferret, ['remote', 'ask', 'office-box', '--for', '4h', '--why', 'Read why it is slow.']),
    pidIn: async (name: string): Promise<number> => {
      await until(
        `${name} written`,
        async () => existsSync(inHome(name)) && (await readFile(inHome(name), 'utf8')).trim() !== '',
      );
      return Number(await readFile(inHome(name), 'utf8'));
    },
    dispose: async (): Promise<void> => {
      worker.kill('SIGTERM');
      // Also after it linked anew, when an older line of its own may still wait for its last word.
      const ended = await Promise.race([worker.exited.then(() => true), Bun.sleep(20_000).then(() => false)]);
      if (!ended) worker.kill('SIGKILL');
      await worker.exited;
      await daemon.dispose();
      relay.stop();
      await rm(root, { recursive: true, force: true });
      if (!ended) throw new Error(`fyw was told to stop and did not end; it said: ${said.slice(-1_500)}`);
    },
  };
}
