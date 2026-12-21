import { expect, test } from 'bun:test';
import {
  currentUser,
  LINGER_FOLDER,
  type LingerHost,
  readLinger,
  THIS_LINGER_HOST,
} from '../../../host/adapters/linger.ts';

const host = (overrides: Partial<LingerHost> = {}): LingerHost => ({
  platform: 'linux',
  user: () => 'alice',
  systemdRunning: async () => true,
  exists: async path => path === `${LINGER_FOLDER}/alice`,
  ...overrides,
});

test('linger is on when systemd has a file for this user, off when it has none', async () => {
  expect(await readLinger(host())).toBe(true);
  expect(await readLinger(host({ user: () => 'bob' }))).toBe(false);
});

test('a running systemd with no linger folder yet (RHEL 8 logind) means linger is off, not unknown', async () => {
  expect(await readLinger(host({ exists: async () => false }))).toBe(false);
});

test('linger says nothing off Linux, without systemd, for an unknown or odd user name, or when a read fails', async () => {
  expect(await readLinger(host({ platform: 'darwin' }))).toBeUndefined();
  expect(await readLinger(host({ systemdRunning: async () => false }))).toBeUndefined();
  expect(await readLinger(host({ user: () => undefined }))).toBeUndefined();
  for (const odd of ['', '../root', 'a/b', '1abc', 'x'.repeat(70)])
    expect(await readLinger(host({ user: () => odd }))).toBeUndefined();
  expect(
    await readLinger(
      host({
        exists: async () => {
          throw new Error('denied');
        },
      }),
    ),
  ).toBeUndefined();
  expect(
    await readLinger(
      host({
        systemdRunning: async () => {
          throw new Error('denied');
        },
      }),
    ),
  ).toBeUndefined();
});

test('the real host reads files: an absent path is false, a present one true, any other failure is thrown', async () => {
  expect(await THIS_LINGER_HOST.exists('/definitely/not/here')).toBe(false);
  expect(await THIS_LINGER_HOST.exists('/')).toBe(true);
  await expect(THIS_LINGER_HOST.exists('/bad\0path')).rejects.toBeDefined();
  expect(typeof (await readLinger()) === 'boolean' || (await readLinger()) === undefined).toBe(true);
});

test('the real host detects a running systemd from its runtime folder', async () => {
  expect(typeof (await THIS_LINGER_HOST.systemdRunning())).toBe('boolean');
});

test('the account name is the passwd entry, or nothing when the host has none', () => {
  expect(currentUser(() => ({ username: 'alice' }))).toBe('alice');
  expect(
    currentUser(() => {
      throw new Error('no entry');
    }),
  ).toBeUndefined();
  expect(THIS_LINGER_HOST.user()).toBe(currentUser());
});
