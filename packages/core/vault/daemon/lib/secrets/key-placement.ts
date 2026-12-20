import { keychainDidNotAnswer, type KeyLocation, type VaultKeySource } from './key-source.ts';
import { SecretStoreError } from './types.ts';

/** The state files placement reads: the key file (it also writes it) and the vault, to tell a new store from a damaged one. */
export type PlacedFile = 'vault' | 'key';

interface PlacedFiles {
  readText(file: PlacedFile): Promise<string | undefined>;
  writeText(file: 'key', text: string): Promise<void>;
}

export interface KeyPlacementDeps {
  readonly files: PlacedFiles;
  /** The keychain adapter this machine has, or `undefined` (no usable program): then a new key is born in its file. */
  readonly keychain: () => Promise<VaultKeySource | undefined>;
}

/** Where the key is and the rule that put it there (`fy doctor`, Settings › Secrets). */
export interface KeyReport {
  readonly location: KeyLocation;
  readonly rule: string;
  readonly protects: string;
}

const FILE_PROTECTS = 'key: file beside the store — protects against a stray copy of the store file only';
const KEYCHAIN_PROTECTS = (name: string): string =>
  `key: ${name} — the state folder alone opens nothing; a process of the same user may still ask the keychain`;
const NAME: Readonly<Record<KeyLocation, string>> = {
  file: 'the key file',
  'macos-keychain': 'the macOS Keychain',
  'secret-service': 'the Secret Service keyring',
};

/**
 * WHERE THE VAULT KEY RESTS, as the files see it: `readText('key')` and `writeText('key')` here are the key file's two
 * doors, so the store, the cipher and every sealed document follow the key wherever it is with no change of their own.
 *
 * A NEW store's key is BORN in the system keychain when the machine has one, and in `state/vault/vault.key` when it
 * has none. That is the whole rule: nothing is ever moved afterwards, in either direction, and nothing is converted.
 * Where a key is found is where it was born (the file first, then the keychain).
 *
 * FAILS CLOSED. A store whose key is in neither place (the keychain was removed, the key file was deleted) is refused
 * with a sentence, never given a fresh key over its ciphertext; a keychain that does not answer (locked, unreachable)
 * is refused too, and a keychain that already holds a key is never written over.
 */
export class KeyPlacement {
  constructor(private readonly deps: KeyPlacementDeps) {}

  async readKey(): Promise<string | undefined> {
    const found = await this.#find();
    if (found.text !== undefined) return found.text;
    if ((await this.deps.files.readText('vault')) === undefined) return undefined;
    throw new SecretStoreError(
      'key_missing',
      "can't open: the store is here but its key is not where it was put. Nothing was changed. Move the state folder aside and set this machine up again",
    );
  }

  async writeKey(text: string): Promise<void> {
    const keychain = await this.deps.keychain();
    if (keychain === undefined) return await this.deps.files.writeText('key', text);
    if ((await keychain.read()) !== undefined)
      throw keychainDidNotAnswer(keychain, 'it already holds a key this daemon did not write');
    await keychain.write(text);
    if ((await keychain.read()) !== text.trim()) throw keychainDidNotAnswer(keychain, 'what it kept did not read back');
  }

  /** `fy doctor`'s answer: where the key is and the rule that put it there. Reads; changes nothing. */
  async report(): Promise<KeyReport> {
    const found = await this.#find();
    if (found.text === undefined && (await this.deps.files.readText('vault')) !== undefined) await this.readKey();
    return found.location === 'file'
      ? {
          location: 'file',
          rule: found.text === undefined ? 'no keychain program on this machine' : 'vault.key',
          protects: FILE_PROTECTS,
        }
      : { location: found.location, rule: 'born in the keychain', protects: KEYCHAIN_PROTECTS(NAME[found.location]) };
  }

  /** The key's text and place; with no key anywhere, the place a new one would be born. */
  async #find(): Promise<{ readonly text: string | undefined; readonly location: KeyLocation }> {
    const fileText = await this.deps.files.readText('key');
    if (fileText !== undefined) return { text: fileText, location: 'file' };
    const keychain = await this.deps.keychain();
    if (keychain === undefined) return { text: undefined, location: 'file' };
    const found = await keychain.read();
    return { text: found === undefined ? undefined : `${found}\n`, location: keychain.location };
  }
}
