import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadIdentity,
  loadPendingIdentity,
  saveIdentity,
  stagePendingIdentity,
  discardPendingIdentity,
  type WorkerIdentity,
} from '../../agent/key-file.ts';
import { rotateCommand } from '../../agent/rotate-command.ts';
import { FileKeyRotation } from '../../agent/rotate.ts';

const identity: WorkerIdentity = {
  version: 1,
  daemonId: `fy_daemon_${'a'.repeat(43)}` as WorkerIdentity['daemonId'],
  deviceId: `fy_device_id_${'w'.repeat(22)}` as WorkerIdentity['deviceId'],
  daemonName: 'host',
  publicKey: 'OLD',
  privateKey: 'old-test-key',
  appSession: 'a'.repeat(22),
  registeredAt: '2026-12-19T09:00:00.000Z',
};
const candidate = (publicKey: string) => ({ publicKey, privateKey: `${publicKey}-test-key`, handle: {} as never });
const rotated = { status: 200, body: { rotated: true, keyRotatedAt: '2026-12-20T10:00:00.000Z' } };
const roots: string[] = [];
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'fyw-rotation-concurrency-'));
  roots.push(root);
  saveIdentity(root, identity);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

test('the production rotate command excludes an overlapping command and recovery cannot discard its in-flight key', async () => {
  const directory = setup();
  const entered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<typeof rotated>();
  const first = rotateCommand({
    directory,
    newKey: async () => candidate('FIRST'),
    open: async () => ({
      request: async () => {
        entered.resolve();
        return await answer.promise;
      },
      close: () => undefined,
    }),
  });
  await entered.promise;
  let generated = false;
  await expect(
    rotateCommand({
      directory,
      newKey: async () => {
        generated = true;
        return candidate('SECOND');
      },
      open: async () => ({ request: async () => rotated, close: () => undefined }),
    }),
  ).rejects.toThrow('already running');
  expect(generated).toBe(false);
  const recovery = new FileKeyRotation(directory, async () => ({}) as never);
  const held = await recovery.pending();
  await recovery.discard(undefined, held);
  expect(loadPendingIdentity(directory)?.publicKey).toBe('FIRST');
  // A reconnect that proves this exact candidate can promote it while the original request is outstanding.
  await recovery.promote(undefined, held);
  answer.resolve(rotated);
  await first;
  expect(loadIdentity(directory)?.publicKey).toBe('FIRST');
});

test('an old request answer or reconnect attempt never settles a different pending candidate', async () => {
  const directory = setup();
  stagePendingIdentity(directory, { ...identity, publicKey: 'FIRST', privateKey: 'FIRST-test-key' });
  const port = new FileKeyRotation(directory, async () => ({}) as never);
  const held = await port.pending();
  discardPendingIdentity(directory, 'FIRST');
  stagePendingIdentity(directory, { ...identity, publicKey: 'SECOND', privateKey: 'SECOND-test-key' });
  await port.promote(undefined, held);
  await port.discard(undefined, held);
  await port.settle(identity.daemonId, rotated, 'FIRST');
  await port.settle(identity.daemonId, { status: 403, body: {} }, 'FIRST');
  expect(loadIdentity(directory)?.publicKey).toBe('OLD');
  expect(loadPendingIdentity(directory)?.publicKey).toBe('SECOND');
});

test('a process crash after staging releases the lock and the next command recovers the accepted candidate before staging another', async () => {
  const directory = setup();
  const command = new URL('../../agent/rotate-command.ts', import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      '--eval',
      `
    import { rotateCommand } from ${JSON.stringify(command)};
    await rotateCommand({ directory: ${JSON.stringify(directory)},
      newKey: async () => (${JSON.stringify(candidate('CRASHED'))}),
      open: async () => ({ request: async () => process.exit(23), close() {} }) });
  `,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  expect(await child.exited).toBe(23);
  expect(loadPendingIdentity(directory)?.publicKey).toBe('CRASHED');
  const recovery = new FileKeyRotation(directory, async () => ({}) as never);
  let reached = false;
  await rotateCommand({
    directory,
    newKey: async () => {
      expect(reached).toBe(true);
      expect(loadIdentity(directory)?.publicKey).toBe('CRASHED');
      return candidate('AFTER');
    },
    open: async () => ({
      request: async given => {
        if (given.method === 'GET') {
          reached = true;
          await recovery.promote(undefined, await recovery.pending());
        }
        return rotated;
      },
      close: () => undefined,
    }),
  });
  expect(loadIdentity(directory)?.publicKey).toBe('AFTER');
  expect(loadPendingIdentity(directory)).toBeUndefined();
});
