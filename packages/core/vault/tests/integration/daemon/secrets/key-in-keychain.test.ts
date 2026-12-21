import { describe, expect, test } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { defineSealedDocument, type SealedName, VaultFile, VaultKeyFile } from '../../../../contract/index.ts';
import { FileSecretDocumentStore } from '../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import { KernelSealedDocuments } from '../../../../daemon/adapters/secrets/kernel-sealed-documents.ts';
import { kernelSealedFiles } from '../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { keychainFinder } from '../../../../daemon/adapters/secrets/keychain-finder.ts';
import { placedKeyFiles } from '../../../../daemon/adapters/secrets/placed-key-files.ts';
import { FileSecretKey, WebCryptoSecretCipher } from '../../../../daemon/adapters/secrets/webcrypto-secret-cipher.ts';
import { KeyPlacement } from '../../../../daemon/lib/secrets/key-placement.ts';
import { keychainDidNotAnswer, type VaultKeySource } from '../../../../daemon/lib/secrets/key-source.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';

/**
 * The key's birth place, end to end over the kernel's REAL state port (on the in-memory host fs) and real WebCrypto:
 * the store and a second plugin's sealed document (Accounts' `login-secrets.json` has this shape) follow a key born in a
 * keychain across restarts; a keychain that stops answering, or is gone, is "can't open", never an empty store and never
 * a new key. Only the keychain is fake here. A separate test runs the actual gjs/Gio adapter against a private
 * D-Bus protocol fixture; real GNOME/KWallet and macOS login-keychain behavior remains a declared gap.
 */

const HOME = '/home/fy';
const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const LOGIN_SECRETS = defineSealedDocument({ name: 'login-secrets', path: 'login-secrets.json' });
const FILES = [VaultFile, VaultKeyFile];

function world() {
  const fs = state.createMemoryHostFs();
  const kc = { writes: 0, value: undefined as string | undefined, locked: false, present: true };
  const source: VaultKeySource = {
    location: 'secret-service',
    describe: () => 'the Secret Service keyring',
    read: async () => {
      if (kc.locked) throw keychainDidNotAnswer(source, 'locked');
      return kc.value;
    },
    write: async text => {
      kc.writes += 1;
      await Promise.resolve();
      if (kc.value !== undefined) throw new Error('duplicate key');
      kc.value = text.trim();
    },
  };
  const start = () => {
    const raw = kernelSealedFiles(state.createStatePort({ home: HOME, pluginId: 'vault', fs, files: FILES }));
    const placement = new KeyPlacement({
      files: raw,
      hasSealedDocuments: () => keys.hasSealedDocuments(),
      keychain: async () => (kc.present ? { kind: 'usable', source } : { kind: 'absent', reason: 'no service' }),
    });
    const files = placedKeyFiles(raw, placement);
    const keys = new FileSecretKey(files);
    const documents = new FileSecretDocumentStore(files);
    const directory = new SecretDirectory(documents, new WebCryptoSecretCipher(keys), CLOCK);
    const sealed = new KernelSealedDocuments(keys, CLOCK);
    const accounts = state.createStatePort({ home: HOME, pluginId: 'accounts', fs, files: [LOGIN_SECRETS.state] });
    return {
      directory,
      vault: new SecretVault(documents, new WebCryptoSecretCipher(keys)),
      login: sealed.open(accounts, LOGIN_SECRETS),
      placement,
    };
  };
  return { fs, kc, start };
}
const at = (fs: state.MemoryHostFs, path: string): string | undefined => fs.snapshot().get(`${HOME}/state/${path}`);

describe('the vault key born in a keychain', () => {
  test('a new store’s key is born in the keychain; the store and a plugin’s sealed document open on a restart', async () => {
    const w = world();
    const first = w.start();
    await first.directory.put('TOKEN', 'token-value-1');
    await first.login.put('acct_1' as SealedName, 'login-password-1');

    expect(w.kc.value).toBeString();
    expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
    const again = w.start();
    expect(await again.directory.list().then(list => list.map(entry => entry.name))).toEqual(['TOKEN']);
    expect(await again.login.get('acct_1' as SealedName)).toBe('login-password-1');
    expect((await again.vault.values()).get('TOKEN')).toBe('token-value-1');
    expect((await again.placement.report()).location).toBe('secret-service');
  });

  test('with no keychain the key is born in the key file, and a keychain that appears later is not used', async () => {
    const w = world();
    w.kc.present = false;
    await w.start().directory.put('TOKEN', 'token-value-1');
    expect(at(w.fs, 'vault/vault.key')).toBeString();

    w.kc.present = true;
    const restart = w.start();
    expect(await restart.directory.list().then(list => list.length)).toBe(1);
    expect(w.kc.value).toBeUndefined();
    expect((await restart.placement.report()).location).toBe('file');
  });

  test('a keychain that stops answering is "can’t open": not empty, no new key, nothing written', async () => {
    const w = world();
    await w.start().directory.put('TOKEN', 'token-value-1');
    const key = w.kc.value;
    const sealed = at(w.fs, 'vault/vault.json');

    w.kc.locked = true;
    const restart = w.start();

    await expect(restart.directory.list()).rejects.toThrow("can't open");
    await expect(restart.directory.put('NEW', 'value')).rejects.toThrow();
    w.kc.locked = false;
    expect(w.kc.value).toBe(key);
    expect(at(w.fs, 'vault/vault.json')).toBe(sealed);
    expect(
      await w
        .start()
        .directory.list()
        .then(list => list.length),
    ).toBe(1);
  });

  test('a store whose key is not where it was put is refused with the sentence, and nothing is minted over it', async () => {
    const w = world();
    await w.start().directory.put('TOKEN', 'token-value-1');
    const sealed = at(w.fs, 'vault/vault.json');

    w.kc.present = false; // the keychain is gone: the key is in neither place
    const restart = w.start();

    await expect(restart.directory.list()).rejects.toThrow('Move the state folder aside and set this machine up again');
    await expect(restart.directory.put('NEW', 'value')).rejects.toThrow('set this machine up again');
    expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
    expect(at(w.fs, 'vault/vault.json')).toBe(sealed);
  });
});

describe('shared first use and Accounts-only damage', () => {
  test.each(['service starts', 'gjs installed'] as const)(
    'doctor absence cannot choose a file key when %s before the first write',
    async change => {
      const w = world();
      let ready = false;
      let stored: string | undefined;
      const raw = kernelSealedFiles(state.createStatePort({ home: HOME, pluginId: 'vault', fs: w.fs, files: FILES }));
      const placement = new KeyPlacement({
        files: raw,
        keychain: keychainFinder({
          paths: {
            bindProgram: async path =>
              path === '/usr/bin/gjs' && (ready || change === 'service starts')
                ? { program: path, check: { argv: [], expected: '' }, verify: async () => true }
                : undefined,
          },
          spawn: {
            run: async (_program, args, options) => {
              if (args[2] === 'create') stored = String(options?.stdin).trim();
              const answer = !ready
                ? { kind: 'service-absent' }
                : args[2] === 'create'
                  ? { kind: 'stored' }
                  : stored === undefined
                    ? { kind: 'empty' }
                    : { kind: 'key', text: stored };
              return { exitCode: 0, signal: null, stdout: JSON.stringify(answer), stderr: '' };
            },
          },
          daemonId: 'doctor-first-write',
        }),
      });
      expect((await placement.report()).location).toBe('file');
      ready = true;
      const keys = new FileSecretKey(placedKeyFiles(raw, placement));
      await keys.ensure();
      expect(stored).toBeString();
      expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
      expect((await placement.report()).location).toBe('secret-service');
    },
  );
  test('overlapping first writes to distinct documents share exactly one key and both open after restart', async () => {
    const w = world();
    const first = w.start();
    await Promise.all([
      first.directory.put('TOKEN', 'token-value-1'),
      first.login.put('acct_1' as SealedName, 'login-password-1'),
    ]);
    expect(w.kc.writes).toBe(1);
    const again = w.start();
    expect(await again.login.get('acct_1' as SealedName)).toBe('login-password-1');
    expect((await again.vault.values()).get('TOKEN')).toBe('token-value-1');
    expect(await again.directory.list().then(list => list.map(entry => entry.name))).toEqual(['TOKEN']);
  });

  test.each(['gone', 'locked', 'empty'] as const)(
    'Accounts-only state with a %s keychain cannot mint a file or a replacement key',
    async failure => {
      const w = world();
      await w.start().login.put('acct_1' as SealedName, 'login-password-1');
      expect(at(w.fs, 'vault/vault.json')).toBeUndefined();
      const originalKey = w.kc.value;
      const originalDoc = at(w.fs, 'accounts/login-secrets.json');
      if (failure === 'gone') w.kc.present = false;
      if (failure === 'locked') w.kc.locked = true;
      if (failure === 'empty') w.kc.value = undefined;
      await expect(w.start().directory.put('NEW', 'value')).rejects.toThrow("can't open");
      expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
      expect(at(w.fs, 'vault/vault.json')).toBeUndefined();
      expect(at(w.fs, 'accounts/login-secrets.json')).toBe(originalDoc);
      expect(w.kc.writes).toBe(1);
      w.kc.present = true;
      w.kc.locked = false;
      w.kc.value = originalKey;
      expect(await w.start().login.get('acct_1' as SealedName)).toBe('login-password-1');
    },
  );

  test('overlapping first writes without a keychain also keep one durable key', async () => {
    const w = world();
    w.kc.present = false;
    const first = w.start();
    await Promise.all([
      first.directory.put('TOKEN', 'token-value-1'),
      first.login.put('acct_1' as SealedName, 'login-password-1'),
    ]);
    expect(w.kc.writes).toBe(0);
    const again = w.start();
    expect(await again.login.get('acct_1' as SealedName)).toBe('login-password-1');
    expect((await again.vault.values()).get('TOKEN')).toBe('token-value-1');
    expect(await again.directory.list().then(list => list.length)).toBe(1);
  });
});
