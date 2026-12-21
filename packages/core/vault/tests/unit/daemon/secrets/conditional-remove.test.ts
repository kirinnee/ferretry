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
