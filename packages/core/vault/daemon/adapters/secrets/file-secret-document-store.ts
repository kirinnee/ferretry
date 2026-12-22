import { sealedIdentity } from '../../lib/secrets/sealed-identity.ts';
import { SecretStoreError, type SecretDocumentStore, type SecretVaultDocument } from '../../lib/secrets/types.ts';
import type { SealedFiles } from './kernel-sealed-files.ts';

/** The sealed vault (`state/vault/vault.json`, spine D16; today's `secrets.json`). */
export const SECRETS_DOCUMENT = 'vault.json';

/** The key the vault is sealed under, in its own file (`state/vault/vault.key`; today's `secrets.key`). */
export const SECRETS_KEY = 'vault.key';

/**
 * The secret vault on disk, and the honest statement of what that protects.
 *
 * WHAT THIS PROTECTS AGAINST — and it is a real, common failure, not a theoretical one:
 *
 *   The vault is ciphertext, and the key lives in a DIFFERENT file with a different name. The single
 *   most likely way a secret escapes a developer machine is one file travelling somewhere it should
 *   not: `state/` swept into a backup, a state home tarred for a bug report, a directory synced to a
 *   cloud drive, a file pasted into a chat. Every one of those moves `secrets.json` without
 *   `secrets.key`, and every one of them now fails safe.
 *
 * WHERE THE KEY IS A FILE, WHAT IT DOES NOT PROTECT AGAINST, and must never be described as protecting against:
 *
 *   Anyone who can read both files. The key sits beside the ciphertext, so anybody with this user
 *   account — or a backup that took the whole directory — has everything. This is encryption at rest
 *   against ACCIDENTS, not against an attacker with local access.
 *
 * WHERE THE KEY IS IN A KEYCHAIN (`key-placement.ts`: the macOS Keychain or the Secret Service, where the machine has
 * one) THE CLAIM IS STRONGER, AND ONLY THERE: a copy of the whole state folder opens nothing, because the key is no
 * longer in it. It is still not a defence against a process of the same user that asks the keychain (on most Linux
 * setups an unlocked Secret Service answers any program on the session bus). This class does not know which it has:
 * it reads "the key file" through `SealedFiles`, and the placement decides where that is. `fy doctor` says where.
 *
 * DAMAGED IS NOT EMPTY. A document that will not parse, or ciphertext whose key file has gone,
 * raises rather than answering an empty vault. Only a state home that has never held a secret
 * answers `undefined`.
 */
export class FileSecretDocumentStore implements SecretDocumentStore {
  /** Counted around every write (before it starts and after it settles, however it ends), so nothing derived from a half-written document is kept. */
  private writes = 0;
  /**
   * The identity of the sealed entries on disk, kept from the one time they were loaded or written here (a write that fails leaves it
   * unknown again). It is valid because this daemon is the ONLY writer while it runs (one constructor, `vault/daemon/index.ts`); a
   * second writer in the same process (a CLI, say) would have to reset it. Another writer between two runs (an older binary after a
   * rollback) is seen by the next process's first load.
   */
  private identityOf: string | undefined;

  constructor(private readonly files: SealedFiles) {}

  version(): number {
    return this.writes;
  }

  /** The durable identity of the saved secrets: a digest of the sorted sealed entries (nothing saved is an empty set), loaded once and kept. */
  async identity(): Promise<string> {
    if (this.identityOf !== undefined) return this.identityOf;
    await this.read();
    if (this.identityOf === undefined)
      throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} changed while its sealed identity was loaded`);
    return this.identityOf;
  }

  async read(): Promise<SecretVaultDocument | undefined> {
    const before = this.writes;
    const raw = await this.files.readText('vault');
    const parsed = raw === undefined ? undefined : parseVaultDocument(raw);
    // Ciphertext with no key is the one state that MUST NOT look like an empty store: the entries
    // are still there, and a person told the vault is empty will write new secrets over them.
    if (
      parsed !== undefined &&
      (Object.keys(parsed.entries).length > 0 || parsed.exportClaims !== undefined) &&
      (await this.files.readText('key')) === undefined
    )
      throw new SecretStoreError('key_missing', `${SECRETS_DOCUMENT} holds sealed secrets and ${SECRETS_KEY} is gone`);
    // Cache only a settled load. A read overlapping a write cannot leave that write's predecessor as the durable identity.
    if (before === this.writes && before % 2 === 0 && this.identityOf === undefined)
      this.identityOf = sealedIdentity(parsed?.entries ?? {});
    return parsed;
  }

  async write(document: SecretVaultDocument): Promise<void> {
    // The kernel writes a `secret` file atomically and `0600` (today's `writeTextAtomic` + `setMode`).
    this.writes += 1;
    // Unknown while the write is in flight: a reader that asks now reads the document (the old one or the new one), never a stale identity.
    this.identityOf = undefined;
    try {
      await this.files.writeText('vault', `${JSON.stringify(document, undefined, 2)}\n`);
      this.identityOf = sealedIdentity(document.entries);
    } catch (error) {
      this.identityOf = undefined;
      throw error;
    } finally {
      this.writes += 1;
    }
  }
}

/**
 * The document, or a refusal naming the file.
 *
 * Nothing from the file body reaches the message. It is ciphertext rather than plaintext, but a
 * parser error that quotes its input is a habit that leaks the moment the shape changes.
 */
export function parseVaultDocument(raw: string): SecretVaultDocument {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} is not JSON`);
  }
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded))
    throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} is not a vault document`);
  const candidate = decoded as Record<string, unknown>;
  if (candidate.format !== 1 || typeof candidate.cipher !== 'string')
    throw new SecretStoreError(
      'unreadable',
      `${SECRETS_DOCUMENT} does not declare the format and cipher this daemon writes`,
    );
  const entries = candidate.entries;
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries))
    throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} has no entry table`);
  const sealed: Record<string, SecretVaultDocument['entries'][string]> = {};
  for (const [name, entry] of Object.entries(entries as Record<string, unknown>)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry))
      throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} entry ${name} is not an object`);
    const fields = entry as Record<string, unknown>;
    if (
      typeof fields.iv !== 'string' ||
      typeof fields.ciphertext !== 'string' ||
      typeof fields.createdAt !== 'string' ||
      typeof fields.updatedAt !== 'string'
    )
      throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} entry ${name} is missing its sealed fields`);
    sealed[name] = {
      iv: fields.iv,
      ciphertext: fields.ciphertext,
      createdAt: fields.createdAt,
      updatedAt: fields.updatedAt,
      ...(fields.kept === true ? { kept: true as const } : {}),
    };
  }
  const claims = candidate.exportClaims;
  if (claims === undefined) return { format: 1, cipher: candidate.cipher, entries: sealed };
  if (
    claims === null ||
    typeof claims !== 'object' ||
    Array.isArray(claims) ||
    typeof (claims as Record<string, unknown>).iv !== 'string' ||
    typeof (claims as Record<string, unknown>).ciphertext !== 'string'
  )
    throw new SecretStoreError('unreadable', `${SECRETS_DOCUMENT} has an invalid secret-copy claim seal`);
  const fields = claims as { iv: string; ciphertext: string };
  return {
    format: 1,
    cipher: candidate.cipher,
    entries: sealed,
    exportClaims: { iv: fields.iv, ciphertext: fields.ciphertext },
  };
}
