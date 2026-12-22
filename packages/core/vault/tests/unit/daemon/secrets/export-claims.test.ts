import { describe, expect, test } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { MAX_SEALED_SECRET_IMPORTS, SecretStoreError } from '../../../../daemon/lib/secrets/types.ts';
import { FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

const START = Date.parse('2026-01-01T00:00:00.000Z');
const id = (index: number) => `fy_secret_import_${String(index).padStart(22, '0')}`;

function world() {
  let ms = START;
  const clock = { now: () => new Date(ms).toISOString() } as unknown as Clock;
  const documents = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const restart = () => new SecretDirectory(documents, cipher, clock);
  return {
    documents,
    cipher,
    restart,
    directory: restart(),
    advance: (delta: number) => {
      ms += delta;
    },
  };
}

describe('durable source claim ledger', () => {
  test('claims are sealed separately, survive unrelated secret writes, and never become secret names or values', async () => {
    const { documents, directory, restart, cipher } = world();
    await directory.put('API_KEY', 'fake-credential-value');
    const identity = await new SecretVault(documents, cipher).savedVersion();

    expect(await directory.claimExport(id(0), START + 360_000)).toBe('claimed');
    expect(await new SecretVault(documents, cipher).savedVersion()).toBe(identity);
    await directory.put('OTHER_KEY', 'another-fake-credential');
    await directory.remove('API_KEY');

    expect(await restart().claimExport(id(0), START + 360_000)).toBe('spent');
    expect((await directory.list()).map(entry => entry.name)).toEqual(['OTHER_KEY']);
    expect([...(await new SecretVault(documents, cipher).values()).keys()]).toEqual(['OTHER_KEY']);
    expect((await documents.read())?.exportClaims?.ciphertext).not.toContain(id(0));
  });

  test('a restart preserves the bound and every live claim; only expired claims make room', async () => {
    const { directory, restart, advance } = world();
    for (let index = 0; index < MAX_SEALED_SECRET_IMPORTS; index++)
      expect(await directory.claimExport(id(index), START + 360_000 + index)).toBe('claimed');
    const restarted = restart();
    expect(await restarted.claimExport(id(100), START + 720_000)).toBe('full');
    expect(await restarted.claimExport(id(0), START + 360_000)).toBe('spent');
    advance(360_000);
    expect(await restarted.claimExport(id(100), START + 720_000)).toBe('claimed');
    expect(await restarted.claimExport(id(1), START + 360_001)).toBe('spent');
    expect(await restarted.claimExport(id(0), START + 360_000)).toBe('expired');
  });

  test('checks expiry again after sealing the ledger and does not persist a late claim', async () => {
    const { directory, documents, cipher, advance } = world();
    const seal = cipher.seal.bind(cipher);
    Object.assign(cipher, {
      seal: async (...args: Parameters<typeof seal>) => {
        const result = await seal(...args);
        advance(360_000);
        return result;
      },
    });

    expect(await directory.claimExport(id(0), START + 360_000)).toBe('expired');
    expect(await documents.read()).toBeUndefined();
  });

  for (const body of [
    'not JSON',
    '[]',
    '{"bad-id":0}',
    JSON.stringify(
      Object.fromEntries(
        Array.from({ length: MAX_SEALED_SECRET_IMPORTS + 1 }, (_, index) => [id(index), START + 360_000]),
      ),
    ),
  ]) {
    test(`a damaged claim ledger fails closed (${body.slice(0, 20)})`, async () => {
      const { directory, documents } = world();
      await directory.claimExport(id(0), START + 360_000);
      const document = (await documents.read())!;
      await documents.write({
        ...document,
        exportClaims: { ...document.exportClaims!, ciphertext: [...body].reverse().join('') },
      });

      await expect(directory.claimExport(id(1), START + 360_000)).rejects.toBeInstanceOf(SecretStoreError);
    });
  }

  test('an opener that returns no ledger fails closed', async () => {
    const { directory, documents, cipher } = world();
    await directory.claimExport(id(0), START + 360_000);
    const before = await documents.read();
    Object.assign(cipher, { openAll: async () => new Map() });

    await expect(directory.claimExport(id(1), START + 360_000)).rejects.toBeInstanceOf(SecretStoreError);
    expect(await documents.read()).toEqual(before);
  });

  test('a failed durable write refuses the claim and the write turn recovers for a retry', async () => {
    const { directory, documents } = world();
    const write = documents.write.bind(documents);
    let writes = 0;
    Object.assign(documents, {
      write: async (...args: Parameters<typeof write>) => {
        if (writes++ === 0) throw new Error('fake disk write failure');
        await write(...args);
      },
    });

    await expect(directory.claimExport(id(0), START + 360_000)).rejects.toThrow('fake disk write failure');
    expect(await directory.claimExport(id(0), START + 360_000)).toBe('claimed');
  });
});
