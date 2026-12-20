import { describe, expect, test } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import {
  defineSealedDocument,
  type SealedName,
  VaultFile,
  VaultKeyFile,
  VaultKeyMovedFile,
} from '../../../../contract/index.ts';
import { FileSecretDocumentStore } from '../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import { KernelSealedDocuments } from '../../../../daemon/adapters/secrets/kernel-sealed-documents.ts';
import { kernelSealedFiles } from '../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { placedKeyFiles, vaultOpensWith } from '../../../../daemon/adapters/secrets/placed-key-files.ts';
import { FileSecretKey, WebCryptoSecretCipher } from '../../../../daemon/adapters/secrets/webcrypto-secret-cipher.ts';
import { KeyPlacement } from '../../../../daemon/lib/secrets/key-placement.ts';
import {
  keychainDidNotAnswer,
  type KeySetting,
  type VaultKeySource,
} from '../../../../daemon/lib/secrets/key-source.ts';
import { SecretDirectory } from '../../../../daemon/lib/secrets/vault.ts';

/**
 * The key's move into a keychain, end to end over the kernel's REAL state port (on the in-memory host fs) and real
 * WebCrypto: the store and a second plugin's sealed document (Accounts' `login-secrets.json` has this shape) are sealed
 * under the file key, the key moves, and after a restart both still open; a keychain that stops answering is
 * "can't open", never an empty store and never a new key. Only the keychain itself is a fake: the real programs
 * (`security`, `secret-tool`) are not on this box and are proved by the macOS and Linux CI jobs (see the PR).
 */

const HOME = '/home/fy';
const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const LOGIN_SECRETS = defineSealedDocument({ name: 'login-secrets', path: 'login-secrets.json' });
const FILES = [VaultFile, VaultKeyFile, VaultKeyMovedFile];

function world() {
  const fs = state.createMemoryHostFs();
  const kc = { value: undefined as string | undefined, locked: false };
  const source: VaultKeySource = {
    location: 'secret-service',
    describe: () => 'the Secret Service keyring',
    read: async () => {
      if (kc.locked) throw keychainDidNotAnswer(source, 'locked');
      return kc.value;
    },
    write: async text => {
      kc.value = text.trim();
    },
  };
  let setting: KeySetting = 'auto';
  const start = () => {
    const raw = kernelSealedFiles(state.createStatePort({ home: HOME, pluginId: 'vault', fs, files: FILES }));
    const placement = new KeyPlacement({
      files: raw,
      keychain: async () => source,
      setting: () => setting,
      verify: async text => await vaultOpensWith(raw, text),
      moved: () => undefined,
      now: () => 0,
    });
    const files = placedKeyFiles(raw, placement);
    const keys = new FileSecretKey(files);
    const documents = new FileSecretDocumentStore(files);
    const directory = new SecretDirectory(documents, new WebCryptoSecretCipher(keys), CLOCK);
    const sealed = new KernelSealedDocuments(keys, CLOCK);
    const accounts = state.createStatePort({ home: HOME, pluginId: 'accounts', fs, files: [LOGIN_SECRETS.state] });
    return { directory, login: sealed.open(accounts, LOGIN_SECRETS), placement };
  };
  return { fs, kc, start, choose: (next: KeySetting) => (setting = next) };
}
const at = (fs: state.MemoryHostFs, path: string): string | undefined => fs.snapshot().get(`${HOME}/state/${path}`);

describe('the vault key in a keychain', () => {
  test('after the move the store and a plugin’s sealed document open on a restart, and nothing was re-sealed', async () => {
    const w = world();
    // Sealed under the FILE key, as every store written before this change is.
    w.choose('file');
    const before = w.start();
    await before.directory.put('TOKEN', 'token-value-1');
    await before.login.put('acct_1' as SealedName, 'login-password-1');
    const sealedBefore = at(w.fs, 'vault/vault.json');
    expect(at(w.fs, 'vault/vault.key')).toBeString();
    w.choose('auto');

    const restart = w.start();
    expect(await restart.directory.list().then(list => list.map(entry => entry.name))).toEqual(['TOKEN']);

    expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
    expect(at(w.fs, 'vault/vault.key.moved')).toBe('secret-service\n');
    expect(w.kc.value).toBeString();
    expect(at(w.fs, 'vault/vault.json')).toBe(sealedBefore);
    const again = w.start();
    expect(await again.login.get('acct_1' as SealedName)).toBe('login-password-1');
    await again.login.put('acct_2' as SealedName, 'login-password-2');
    await again.directory.put('MORE', 'more-value');
    expect(await w.start().login.get('acct_2' as SealedName)).toBe('login-password-2');
  });

  test('a keychain that stops answering is "can’t open": not empty, no new key, nothing written', async () => {
    const w = world();
    const first = w.start();
    await first.directory.put('TOKEN', 'token-value-1');
    expect(w.kc.value).toBeString(); // a new key was minted straight into the keychain
    expect(at(w.fs, 'vault/vault.key')).toBeUndefined();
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

  test('choosing the file afterwards brings the key back and the store opens from it', async () => {
    const w = world();
    await w.start().directory.put('TOKEN', 'token-value-1');
    expect(at(w.fs, 'vault/vault.key.moved')).toBeString();

    w.choose('file');
    const back = w.start();

    expect(await back.directory.list().then(list => list.length)).toBe(1);
    expect(at(w.fs, 'vault/vault.key')).toBeString();
    expect(at(w.fs, 'vault/vault.key.moved')).toBeUndefined();
  });
});
