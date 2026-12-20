import { keychainDidNotAnswer, type KeyLocation, type KeySetting, type VaultKeySource } from './key-source.ts';
import { SecretStoreError } from './types.ts';

/** The state files placement touches. `moved` is the marker `vault.key.moved`: it names WHERE the key went, never the key. */
export type PlacedFile = 'vault' | 'key' | 'moved';

interface PlacedFiles {
  readText(file: PlacedFile): Promise<string | undefined>;
  writeText(file: PlacedFile, text: string): Promise<void>;
  remove(file: 'key' | 'moved'): Promise<void>;
}

/** What a placement change tells the audit log: a place, never the key. */
export interface KeyMove {
  readonly action: 'moved' | 'moved-back';
  readonly from: KeyLocation;
  readonly to: KeyLocation;
}

export interface KeyPlacementDeps {
  /** The state folder's files: the key file, the marker and (read only) the vault. */
  readonly files: PlacedFiles;
  /** The keychain adapter this machine has, or `undefined` (no usable program): then the key stays in its file. */
  readonly keychain: () => Promise<VaultKeySource | undefined>;
  /** `config/vault.yaml` `key:` as in effect, read at every use. */
  readonly setting: () => KeySetting;
  /** Opens the store with this key text; throws when it cannot. Run on the READ-BACK key before the file is removed. */
  readonly verify: (keyText: string) => Promise<void>;
  readonly moved: (move: KeyMove) => void;
  /** Milliseconds; a failed move is tried again no sooner than {@link RETRY_AFTER_MS}. */
  readonly now: () => number;
}

export const RETRY_AFTER_MS = 5 * 60_000;

/** Where the key is, and the rule that put it there (`fy doctor`, Settings › Secrets). */
export interface KeyReport {
  readonly location: KeyLocation;
  readonly rule: string;
  readonly protects: string;
  readonly problem?: string;
}

const FILE_PROTECTS = 'key: file beside the store — protects against a stray copy of the store file only';
const KEYCHAIN_PROTECTS = (name: string): string =>
  `key: ${name} — the state folder alone opens nothing; a process of the same user may still ask the keychain`;
const LOCATIONS: readonly KeyLocation[] = ['macos-keychain', 'secret-service'];
const NAME: Readonly<Record<KeyLocation, string>> = {
  file: 'the key file',
  'macos-keychain': 'the macOS Keychain',
  'secret-service': 'the Secret Service keyring',
};

/**
 * WHERE THE VAULT KEY RESTS, as the files see it: `readText('key')` and `writeText('key')` here are the key file's
 * two doors, so the store, the cipher and every sealed document (Accounts' `login-secrets.json`, the git-accounts
 * documents) follow the key wherever it is with no change of their own.
 *
 * - `file` (setting, or no keychain on this machine): today's behaviour, unchanged.
 * - `auto` / `keychain` with a keychain: a key found in the FILE is moved once (marked, retry-safe, below); a new key is
 *   minted straight into the keychain.
 *
 * THE MOVE: write the keychain, READ IT BACK and compare, open the store with the read-back key, write the marker and
 * only then remove the file. Any failure leaves the file where it was and the store opening from it; a failed move is
 * tried again after {@link RETRY_AFTER_MS}. A keychain that already holds a DIFFERENT key is never overwritten.
 *
 * DAMAGED IS NOT EMPTY. Once the marker says the key is in a keychain, a keychain that does not answer (locked,
 * unreachable, gone) raises "can't open …", never "no key" and never a fresh one: nothing here mints over a marker.
 */
export class KeyPlacement {
  #nextMove = 0;
  #problem: string | undefined;
  #inFlight: Promise<void> | undefined;

  constructor(private readonly deps: KeyPlacementDeps) {}

  /** The two doors the sealed files put on the key: pass this where a `SealedFiles` goes. */
  async readKey(): Promise<string | undefined> {
    const { files } = this.deps;
    const where = await this.#marked();
    const keychain = await this.deps.keychain();
    if (where !== undefined) return await this.#readMoved(where, keychain);
    const fileText = await files.readText('key');
    if (keychain === undefined || this.deps.setting() === 'file') return fileText;
    if (fileText === undefined) {
      // No file and no marker: only a lost marker leaves a key in a keychain. A keychain that will not answer is damaged.
      const found = await keychain.read();
      if (found === undefined) return undefined;
      await files.writeText('moved', `${keychain.location}\n`);
      return `${found}\n`;
    }
    await this.#moveOnce(keychain, fileText);
    return fileText;
  }

  async writeKey(text: string): Promise<void> {
    const { files } = this.deps;
    if ((await files.readText('moved')) !== undefined)
      throw new SecretStoreError('key_missing', 'the vault key is in a keychain; a new one is never made over it');
    const keychain = await this.deps.keychain();
    if (keychain === undefined || this.deps.setting() === 'file') return await files.writeText('key', text);
    try {
      if ((await keychain.read()) !== undefined)
        throw keychainDidNotAnswer(keychain, 'it already holds a key this daemon did not write');
      await keychain.write(text);
      if ((await keychain.read()) !== text.trim())
        throw keychainDidNotAnswer(keychain, 'what it kept did not read back');
    } catch (error) {
      // A keychain that cannot be written must not leave ferrets without a key: the file keeps it, and the report says why.
      this.#problem = reasonOf(error);
      return await files.writeText('key', text);
    }
    await files.writeText('moved', `${keychain.location}\n`);
  }

  /** `fy doctor`'s and Settings' answer: where the key is and the rule that put it there. Reads; changes nothing. */
  async report(): Promise<KeyReport> {
    const where = await this.#marked();
    const keychain = await this.deps.keychain();
    if (where !== undefined)
      return {
        location: where,
        rule:
          this.deps.setting() === 'file'
            ? 'moved back to the file once the owner confirms key: file'
            : 'vault.key.moved',
        protects: KEYCHAIN_PROTECTS(NAME[where]),
      };
    const rule =
      this.deps.setting() === 'file'
        ? 'config/vault.yaml key: file'
        : keychain === undefined
          ? 'no keychain program on this machine'
          : 'a keychain is here and the move has not completed';
    return {
      location: 'file',
      rule,
      protects: FILE_PROTECTS,
      ...(this.#problem === undefined ? {} : { problem: this.#problem }),
    };
  }

  async #marked(): Promise<KeyLocation | undefined> {
    const text = (await this.deps.files.readText('moved'))?.trim();
    if (text === undefined || text === '') return undefined;
    const where = LOCATIONS.find(location => location === text);
    if (where === undefined)
      throw new SecretStoreError('unreadable', 'vault.key.moved does not name a place this daemon knows');
    return where;
  }

  async #readMoved(where: KeyLocation, keychain: VaultKeySource | undefined): Promise<string> {
    const { files } = this.deps;
    if (keychain === undefined || keychain.location !== where)
      throw new SecretStoreError(
        'unreadable',
        `can't open: the key is in ${NAME[where]} and this machine cannot reach it. The store is not empty; nothing was changed`,
      );
    if (this.deps.setting() === 'file') return await this.#moveBack(keychain);
    const found = await keychain.read();
    if (found === undefined)
      throw new SecretStoreError(
        'key_missing',
        `can't open: the key is in ${NAME[where]} and it holds no key now. The store is not empty; nothing was changed`,
      );
    // A file left behind by a move that stopped after its marker is removed only when it is the same key.
    if ((await files.readText('key'))?.trim() === found) await files.remove('key').catch(() => undefined);
    return `${found}\n`;
  }

  /** `key: file` after the owner confirmed it: the key comes back to the file, checked, and the marker goes. */
  async #moveBack(keychain: VaultKeySource): Promise<string> {
    const { files } = this.deps;
    const found = await keychain.read();
    if (found === undefined)
      throw new SecretStoreError(
        'key_missing',
        `can't open: the key is in ${NAME[keychain.location]} and it holds no key now`,
      );
    await files.writeText('key', `${found}\n`);
    if ((await files.readText('key'))?.trim() !== found)
      throw new SecretStoreError('unreadable', 'the key file did not read back; the key stays in the keychain');
    await files.remove('moved');
    this.deps.moved({ action: 'moved-back', from: keychain.location, to: 'file' });
    return `${found}\n`;
  }

  async #moveOnce(keychain: VaultKeySource, fileText: string): Promise<void> {
    if (this.#inFlight !== undefined) return await this.#inFlight;
    if (this.deps.now() < this.#nextMove) return;
    this.#inFlight = this.#move(keychain, fileText.trim()).finally(() => {
      this.#inFlight = undefined;
    });
    return await this.#inFlight;
  }

  async #move(keychain: VaultKeySource, key: string): Promise<void> {
    const { files } = this.deps;
    try {
      const existing = await keychain.read();
      if (existing !== undefined && existing !== key)
        throw keychainDidNotAnswer(keychain, 'it already holds a different key; it was not overwritten');
      await keychain.write(key);
      const back = await keychain.read();
      if (back !== key) throw keychainDidNotAnswer(keychain, 'what it kept did not read back');
      await this.deps.verify(`${back}\n`);
      await files.writeText('moved', `${keychain.location}\n`);
      await files.remove('key');
      this.#problem = undefined;
      this.deps.moved({ action: 'moved', from: 'file', to: keychain.location });
    } catch (error) {
      this.#problem = reasonOf(error);
      this.#nextMove = this.deps.now() + RETRY_AFTER_MS;
    }
  }
}

/** A refusal's own sentence; nothing else is ever quoted (an error from a program could carry text we did not write). */
const reasonOf = (error: unknown): string =>
  error instanceof SecretStoreError ? error.message : 'the move to the keychain did not complete';
