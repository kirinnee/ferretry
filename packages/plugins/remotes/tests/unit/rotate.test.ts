import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceKey } from '../../agent/device-key.ts';
import {
  identityPath,
  loadIdentity,
  loadPendingIdentity,
  saveIdentity,
  type WorkerIdentity,
} from '../../agent/key-file.ts';
import { FileKeyRotation, rotateKey, submitOverTransport } from '../../agent/rotate.ts';
import { WORKER_KEY_ROTATION_PATH } from '@ferretry/plugin-access/contract';

const identity: WorkerIdentity = {
  version: 1,
  daemonId: `fy_daemon_${'a'.repeat(43)}` as WorkerIdentity['daemonId'],
  deviceId: `fy_device_id_${'w'.repeat(22)}` as WorkerIdentity['deviceId'],
  daemonName: 'workstation',
  publicKey: 'b2xk',
  privateKey: 'OLD-PRIVATE',
  appSession: 'A'.repeat(22),
  registeredAt: '2026-12-19T09:00:00.000Z',
};
const next: DeviceKey = { publicKey: 'bmV3', privateKey: 'NEW-PRIVATE', handle: { algorithm: 'new' } as never };

const roots: string[] = [];
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'fyw-rot-'));
  roots.push(root);
  const directory = join(root, 'worker');
  saveIdentity(directory, identity);
  return directory;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ports = (directory: string, submit: () => Promise<'rotated' | 'refused'>) => ({
  directory,
  identity,
  newKey: async () => next,
  submit,
});

describe('rotating the key', () => {
  test('the daemon took it: the new key replaces the file in one step, still 0600, and nothing is left beside it', async () => {
    const directory = setup();
    let during: string | undefined;
    const said = await rotateKey(
      ports(directory, async () => {
        // While the answer is awaited the OLD key is still THE identity and the new one waits beside it.
        during = `${loadIdentity(directory)?.privateKey}/${loadPendingIdentity(directory)?.privateKey}`;
        return 'rotated';
      }),
    );
    expect(said).toBe('rotated');
    expect(during).toBe('OLD-PRIVATE/NEW-PRIVATE');
    expect(loadIdentity(directory)).toMatchObject({
      privateKey: 'NEW-PRIVATE',
      publicKey: 'bmV3',
      deviceId: identity.deviceId,
    });
    expect(statSync(identityPath(directory)).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual(['identity.json']);
  });

  test('refused: the old key stays and the replacement is forgotten', async () => {
    const directory = setup();
    expect(await rotateKey(ports(directory, async () => 'refused'))).toBe('refused');
    expect(loadIdentity(directory)?.privateKey).toBe('OLD-PRIVATE');
    expect(readdirSync(directory)).toEqual(['identity.json']);
  });

  test('no answer: both keys are kept so the transport can recover, and the pending one is 0600', async () => {
    const directory = setup();
    const said = await rotateKey(
      ports(directory, async () => {
        throw new Error('the session ended');
      }),
    );
    expect(said).toBe('unsettled');
    expect(loadIdentity(directory)?.privateKey).toBe('OLD-PRIVATE');
    expect(loadPendingIdentity(directory)?.privateKey).toBe('NEW-PRIVATE');
    expect(statSync(join(directory, 'identity.pending.json')).mode & 0o777).toBe(0o600);
  });

  test('the transport port: pending is the staged key, promote swaps it in, discard drops it', async () => {
    const directory = setup();
    const handles: string[] = [];
    const port = new FileKeyRotation(directory, async privateKey => {
      handles.push(privateKey);
      return { algorithm: privateKey } as never;
    });
    expect(await port.pending()).toBeUndefined();
    await rotateKey(ports(directory, async () => Promise.reject(new Error('lost'))));
    expect(await port.pending()).toEqual({ algorithm: 'NEW-PRIVATE' } as never);
    await port.promote();
    expect(loadIdentity(directory)?.privateKey).toBe('NEW-PRIVATE');
    expect(await port.pending()).toBeUndefined();

    await rotateKey(ports(directory, async () => Promise.reject(new Error('lost'))));
    await port.discard();
    expect(loadPendingIdentity(directory)).toBeUndefined();
    // It amends nothing but the rotation request: another request, or no staged key, passes as it was.
    const request = { method: 'GET', path: '/x' };
    expect(await port.amend({} as never, {} as never, request)).toEqual({ request, rotated: false });
    const rotation = { method: 'POST', path: WORKER_KEY_ROTATION_PATH, body: {} };
    expect(await port.amend({} as never, {} as never, rotation)).toEqual({ request: rotation, rotated: false });
    expect(await port.amend({} as never, {} as never, { ...rotation, method: 'GET' })).toMatchObject({
      rotated: false,
    });
  });

  const ROTATED = { rotated: true, keyRotatedAt: '2026-12-20T10:00:00.000Z' };
  const wired = (directory: string) => {
    const signed: { deviceId: string; handle: unknown; publicKey: string }[] = [];
    const port = new FileKeyRotation(directory, async privateKey => ({ algorithm: privateKey }) as never);
    const session = {
      rotateBy: () => undefined,
      signRotation: async (deviceId: string, handle: unknown, publicKey: string) => {
        signed.push({ deviceId, handle, publicKey });
        return { deviceKey: publicKey, proof: 'PROOF' };
      },
    };
    return { port, session, signed };
  };

  test('the rotation request carries the staged key and its proof signed on the session that carries it', async () => {
    const directory = setup();
    const { port, session, signed } = wired(directory);
    await rotateKey(ports(directory, async () => Promise.reject(new Error('lost'))));
    const amended = await port.amend(
      session,
      { daemonId: identity.daemonId, deviceId: identity.deviceId },
      {
        method: 'post',
        path: WORKER_KEY_ROTATION_PATH,
        body: {},
      },
    );
    expect(amended).toEqual({
      request: { method: 'post', path: WORKER_KEY_ROTATION_PATH, body: { deviceKey: 'bmV3', proof: 'PROOF' } },
      rotated: true,
    });
    expect(signed).toEqual([{ deviceId: identity.deviceId, handle: { algorithm: 'NEW-PRIVATE' }, publicKey: 'bmV3' }]);
  });

  test('the answer settles it: rotated promotes the staged key; a refusal or a malformed answer forgets it', async () => {
    const directory = setup();
    const { port } = wired(directory);
    await rotateKey(ports(directory, async () => Promise.reject(new Error('lost'))));
    await port.settle(identity.daemonId, { status: 200, body: ROTATED });
    expect(loadIdentity(directory)?.privateKey).toBe('NEW-PRIVATE');

    for (const answer of [
      { status: 409, body: { code: 'worker_key_same_key' } },
      { status: 200, body: { rotated: false } },
      { status: 200, body: {} },
    ]) {
      await rotateKey(ports(directory, async () => Promise.reject(new Error('lost'))));
      await port.settle(identity.daemonId, answer);
      expect(loadPendingIdentity(directory)).toBeUndefined();
      expect(loadIdentity(directory)?.privateKey).toBe('NEW-PRIVATE');
    }
  });

  test('submit over the transport asks the route with an empty body and reads only a rotated answer as rotated', async () => {
    const sent: unknown[] = [];
    const send = (answer: { status: number; body: unknown }) => ({
      request: async (given: unknown) => {
        sent.push(given);
        return answer;
      },
    });
    expect(await submitOverTransport(send({ status: 200, body: ROTATED }))()).toBe('rotated');
    expect(sent).toEqual([{ method: 'POST', path: WORKER_KEY_ROTATION_PATH, body: {} }]);
    expect(await submitOverTransport(send({ status: 403, body: { code: 'worker_key_bad_proof' } }))()).toBe('refused');
    expect(await submitOverTransport(send({ status: 200, body: 'x' }))()).toBe('refused');
    const lost = { request: async () => Promise.reject(new Error('no answer')) };
    await expect(submitOverTransport(lost)()).rejects.toThrow('no answer');
  });
});
