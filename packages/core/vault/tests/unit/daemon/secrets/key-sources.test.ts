import { describe, expect, test } from 'bun:test';
import { keyDoctor } from '../../../../daemon/lib/secrets/key-doctor.ts';
import {
  keychainDidNotAnswer,
  keyTextOrRefuse,
  type VaultKeySource,
} from '../../../../daemon/lib/secrets/key-source.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const source: VaultKeySource = {
  location: 'secret-service',
  describe: () => 'the Secret Service keyring',
  read: async () => undefined,
  write: async () => undefined,
};

describe('the key source helpers', () => {
  test('a refusal names the keychain and the cause, and says the store is not empty', () => {
    const refusal = keychainDidNotAnswer(source, 'locked');

    expect(refusal.message).toBe(
      "can't open: the key is in the Secret Service keyring and it did not answer (locked). The store is not empty; nothing was changed",
    );
    expect(refusal.failure).toBe('unreadable');
  });

  test('a keychain answers the key text, or is refused for answering anything else (never quoted)', () => {
    expect(keyTextOrRefuse(source, `${KEY}\n`)).toBe(KEY);
    const refused = (() => {
      try {
        return keyTextOrRefuse(source, 'something-else-entirely');
      } catch (error) {
        return error as Error;
      }
    })();
    expect((refused as Error).message).toContain('not the vault key');
    expect((refused as Error).message).not.toContain('something-else-entirely');
  });
});

describe('the vault key row of fy doctor', () => {
  const report = (found: Awaited<ReturnType<Parameters<typeof keyDoctor>[0]>>) => keyDoctor(async () => found)();

  test('a keychain is ok; a file warns in the exact words', async () => {
    expect(
      await report({
        location: 'secret-service',
        rule: 'born in the keychain',
        protects: 'key: the Secret Service keyring',
      }),
    ).toMatchObject({ state: 'ok' });
    const warning = await report({
      location: 'file',
      rule: 'no keychain program on this machine',
      protects: 'key: file beside the store — protects against a stray copy of the store file only',
    });
    expect(warning).toMatchObject({ state: 'warn', requirement: 'optional', name: 'vault key' });
    expect(warning?.detail).toContain('(no keychain program on this machine)');
  });

  test('a key that cannot be located fails', async () => {
    expect(
      await keyDoctor(async () => {
        throw new Error("can't open: damaged");
      })(),
    ).toMatchObject({ state: 'fail', detail: "can't open: damaged" });
    expect(
      await keyDoctor(async () => {
        throw 'x';
      })(),
    ).toMatchObject({ state: 'fail' });
  });
});
