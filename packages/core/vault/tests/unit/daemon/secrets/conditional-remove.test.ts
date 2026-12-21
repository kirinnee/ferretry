import { expect, test } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { SecretDirectory } from '../../../../daemon/lib/secrets/vault.ts';
import { MemorySecretDocuments } from '../support.ts';

test('a take-back queued behind a rotation cannot remove the replacement', async () => {
  // Arrange
  let serial = 0;
  const cipher = {
    algorithm: 'TEST',
    seal: async () => ({ iv: String(++serial), ciphertext: 'opaque' }),
    openAll: async () => new Map(),
  };
  const directory = new SecretDirectory(new MemorySecretDocuments(), cipher, {
    now: () => '2026-01-01T00:00:00.000Z',
  } as unknown as Clock);
  await directory.put('PROXY_TEST', 'first');
  const write = await directory.writeIdentity('PROXY_TEST');
  // Act
  const rotating = directory.put('PROXY_TEST', 'replacement');
  const removing = directory.removeIf('PROXY_TEST', write!);
  await rotating;
  // Assert
  expect(await removing).toBe(false);
  expect((await directory.list()).map(one => one.name)).toEqual(['PROXY_TEST']);
  expect(await directory.removeIf('PROXY_TEST', (await directory.writeIdentity('PROXY_TEST'))!)).toBe(true);
  expect(await directory.removeIf('PROXY_TEST', write!)).toBe(false);
});

test('a failed ownership record prevents a create from committing', async () => {
  const directory = new SecretDirectory(
    new MemorySecretDocuments(),
    {
      algorithm: 'TEST',
      seal: async () => ({ iv: 'write-1', ciphertext: 'opaque' }),
      openAll: async () => new Map(),
    },
    { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock,
  );
  await expect(
    directory.putNewIdentified('PROXY_POOL_TEST', 'synthetic', async () => {
      throw new Error('ownership unavailable');
    }),
  ).rejects.toThrow('ownership unavailable');
  expect(await directory.list()).toEqual([]);
});

test('a failed value write after ownership recording leaves no value and a retry can create', async () => {
  const documents = new MemorySecretDocuments();
  const write = documents.write.bind(documents);
  let identity: string | undefined;
  let serial = 0;
  const directory = new SecretDirectory(
    documents,
    {
      algorithm: 'TEST',
      seal: async () => ({ iv: String(++serial), ciphertext: 'opaque' }),
      openAll: async () => new Map(),
    },
    { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock,
  );
  documents.write = async () => {
    throw new Error('value unavailable');
  };
  await expect(
    directory.putNewIdentified('PROXY_POOL_TEST', 'synthetic', async next => {
      identity = next;
    }),
  ).rejects.toThrow('value unavailable');
  expect(identity).toBeDefined();
  expect(await directory.list()).toEqual([]);
  documents.write = write;
  expect(
    (
      await directory.putNewIdentified('PROXY_POOL_TEST', 'fresh', async next => {
        identity = next;
      })
    ).kind,
  ).toBe('stored');
  expect(await directory.writeIdentity('PROXY_POOL_TEST')).toBe(identity!);
});
