import { SecretStoreError } from './types.ts';

/** Where the vault key can rest. `file` is `state/vault/vault.key`; the other two are an operating system's own keychain. */
export type KeyLocation = 'file' | 'macos-keychain' | 'secret-service';

/**
 * One place the vault key can be kept (read / write / describe). The key travels as the text the key file has always
 * held (base64 of 32 bytes, no newline); an adapter changes the spelling for its own store (macOS keeps hex) but never
 * puts the key in an argument, an environment variable or a log.
 *
 * `read` answers `undefined` ONLY when the store answered "nothing there". A store that did not answer (locked,
 * unreachable, timed out) THROWS: damaged is never absent, because "absent" would mint a new key over a store that
 * still holds ciphertext.
 */
export interface VaultKeySource {
  readonly location: KeyLocation;
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  /** One short phrase for a person (never the key): "the macOS Keychain", "the Secret Service". */
  describe(): string;
}

/** Discovery keeps absence separate from every failed answer. */
export type KeychainLookup =
  | { readonly kind: 'absent'; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly sentence: string }
  | { readonly kind: 'usable'; readonly source: VaultKeySource };

/** What a keychain adapter needs from the kernel's spawn port: one program run with the secret on STDIN only. */
export type KeyCommand = (
  program: string,
  args: readonly string[],
  stdin: string | undefined,
) => Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>;

/** A keychain refusal that names the cause in a sentence and never the key. */
export const keychainDidNotAnswer = (source: VaultKeySource, why: string): SecretStoreError =>
  new SecretStoreError(
    'unreadable',
    `can't open: the key is in ${source.describe()} and it did not answer (${why}). The store is not empty; nothing was changed`,
  );

const BASE64_KEY = /^[A-Za-z0-9+/]{43}=$/u;

/** The key text an adapter hands back, or a refusal: a store answering something that is not a 32-byte key is damaged. */
export function keyTextOrRefuse(source: VaultKeySource, text: string): string {
  const trimmed = text.trim();
  if (!BASE64_KEY.test(trimmed)) throw keychainDidNotAnswer(source, 'it answered something that is not the vault key');
  return trimmed;
}
