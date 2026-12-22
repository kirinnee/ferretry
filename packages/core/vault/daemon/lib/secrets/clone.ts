/**
 * Copying secrets from one machine to another WITHOUT a value ever reaching a caller.
 *
 * READ `docs/secrets.md` ("Copying secrets to another machine") FOR THE THREAT MODEL. In one paragraph:
 * the TARGET opens an import — a one-time X25519 key pair whose public half it signs with its own daemon
 * identity — and the SOURCE, after a passkey confirmation for this act alone, seals the chosen values to
 * that key (X25519 → HKDF-SHA256 → AES-256-GCM, bound to both daemon ids, the import id and the expiry).
 * The browser that carries the bundle between them holds neither private key, so what it relays is
 * opaque to it. The target opens the bundle ONCE, files the values in its own store, and forgets the
 * import whether or not it opened.
 *
 * TWO CLASSES ON PURPOSE, one per end, for the reason `vault.ts` splits its two:
 *
 * - `SecretImportService` (the target) is handed a `SecretDirectory`, which can WRITE a value and never
 *   read one. It holds the import's private key in memory and nowhere else.
 * - `SecretExportService` (the source) is handed a `SecretVault`: it is the SIXTH holder, and like the
 *   other five it never returns what it read. Its only output is ciphertext sealed to another machine's
 *   key, which no caller of this daemon can open.
 *
 * WHAT IT DOES NOT PROVE: that the target is a machine the OWNER owns. The offer proves only that whoever
 * holds the key the target's daemon id fingerprints asked for these values. A caller who may confirm this
 * act could hand the source an offer from an identity of their own — but that caller already holds
 * `secrets.use` on the source and could run `echo $KEY` through it. The source's security log records the
 * import id, and the target's records the same id, so a copy that went somewhere unexpected is visible.
 */

import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import { MAX_SECRETS_PER_DAEMON, SecretValueSchema } from '../../../contract/index.ts';
import {
  concatBytes,
  fromBase64Url,
  fromBase64UrlFixed,
  lengthPrefixed,
  toBase64Url,
  utf8Bytes,
  utf8Text,
} from '@ferretry/std/sealing';
import {
  AEAD_KEY_BYTES,
  AEAD_NONCE_BYTES,
  type CloneCrypto,
  ED25519_SIGNATURE_BYTES,
  type PrivateKeyHandle,
  publicKeyMatchesDaemonId,
  X25519_PUBLIC_KEY_BYTES,
} from '@ferretry/std/sealing';
import { SecretStoreError, UnknownSecretError } from './types.ts';
import { lookupFor } from './resolve.ts';
import type { SecretDirectory, SecretVault } from './vault.ts';
import {
  type CloneableSecretName,
  CloneableSecretNameSchema,
  type CloneAccountsFiled,
  type CopyIncompleteFacts,
  CloneAccountsFiledSchema,
  CloneAccountsRefused,
  type CloneSealer,
  type DaemonId,
  type SealedPart,
  SECRET_CLONE_SCHEMA_VERSION,
  SECRET_IMPORT_TTL_SECONDS,
  type SealedSecretBundle,
  type SecretCloneAccounts,
  type SecretCloneAccountsAsk,
  type SecretCloneRefusal,
  type SecretExportRequest,
  type SecretExportResponse,
  type SecretImportId,
  type SecretImportOffer,
  type SecretImportOpenRequest,
  type SecretImportResult,
  SECRET_COPY_SCOPE,
} from '../../../contract/index.ts';

/** Domain separation: an offer signature can never be replayed as a relay claim, or the reverse. */
const OFFER_SIGNATURE_LABEL = 'ferretry-secret-import-offer-v2';
/** The authenticated header of a bundle. */
const BUNDLE_HEADER_LABEL = 'ferretry-secret-clone-bundle-v1';
/** The HKDF label the bundle key is expanded under. */
const BUNDLE_KEY_LABEL = 'ferretry-secret-clone-key-v1';
/** The HKDF label the ACCOUNTS PART's own key is expanded under (from the bundle key: one exchange, two keys, so no nonce is ever shared). */
const ACCOUNTS_KEY_LABEL = 'ferretry-secret-clone-accounts-key-v1';
/** Authenticated with the header, so an accounts part can never be opened as the secrets part or the reverse. */
const ACCOUNTS_PART_LABEL = 'ferretry-secret-clone-accounts-part-v1';

/** 128 random bits per import id. */
const IMPORT_ID_BYTES = 16;
const IMPORT_ID_PREFIX = 'fy_secret_import_';

/** How many imports may be open at once. A forgotten one costs memory until it expires; this bounds it. */
export const MAX_OPEN_SECRET_IMPORTS = 8;

/**
 * How far apart two machines' clocks may be before an offer reads as expired or as overlong.
 *
 * The SOURCE checks the target's expiry against its own clock, so a strict comparison would refuse a
 * perfectly good offer from a machine a few seconds ahead. The binding that matters is the target's own,
 * which reads one clock and allows nothing.
 */
const CLOCK_SKEW_MS = 60_000;

const TTL_MS = SECRET_IMPORT_TTL_SECONDS * 1000;

/** What a store write that failed with anything but a `SecretStoreError` is called: its own words can hold a path. */
const STORE_WORDS = 'the secret store could not be written';

/** A clone step that refused, carrying the closed reason a client words. */
/** Names this machine already checked against the clone grammar (an opened bundle carries no other), as that type. */
const named = (list: readonly string[]): readonly CloneableSecretName[] => list as readonly CloneableSecretName[];

export class SecretCloneError extends Error {
  constructor(
    readonly refusal: SecretCloneRefusal,
    message: string,
    /** `copy_incomplete` only: what the copy left behind, as names beside the sentence (never a value, a path or a disk error). */
    readonly facts?: CopyIncompleteFacts,
  ) {
    super(message);
    this.name = 'SecretCloneError';
  }
}

/** What this machine's identity says of an offer it signed: its id, its public key (SPKI, base64url) and the signature. */
interface SignedCloneOffer {
  readonly daemonId: DaemonId;
  readonly identityKey: string;
  readonly signature: string;
}

/**
 * This daemon's own identity, read when a clone needs it. The KEY NEVER REACHES THIS FILE: the kernel signs the offer's
 * fields under the secret-offer label (`kernel.signer.signSecretOffer`) and nothing else, so there is no "sign these
 * bytes" here. `undefined`: it cannot be read.
 */
export interface SecretCloneIdentitySource {
  daemonId(): Promise<DaemonId | undefined>;
  signOffer(
    fields: Omit<SecretImportOffer, 'daemonId' | 'identityKey' | 'signature'>,
  ): Promise<SignedCloneOffer | undefined>;
}

/**
 * What a sealed bundle opens to. Values exist only between `seal` and `open`, never on a wire in clear.
 *
 * SIGN-INS ARE NOT HERE, AND THE TYPE CANNOT HOLD ONE. Owner decision 2026-10-20: "don't copy sign-in,
 * copy env var credentials only". A copied refresh token would live on two machines, and a provider that
 * rotates refresh tokens signs one of them out the first time the other refreshes. A Claude or Codex
 * login is a file in a credential store, not a vault entry, so it has no name to put here; the one
 * sign-in token the vault does hold (an MCP server's access token) is refused by
 * {@link CloneableSecretNameSchema}, which is what every name below is. A login does not travel as an
 * `entries` row, or any other field: the person signs in on the receiving machine (docs/secrets.md).
 */
const BundlePlaintextSchema = z.strictObject({
  // None is allowed: a copy of accounts alone holds no secret (the bundle schema refuses a copy of nothing at all).
  entries: z.array(z.tuple([CloneableSecretNameSchema, SecretValueSchema])).max(MAX_SECRETS_PER_DAEMON),
});

/** The bytes an offer's signature covers. Length-prefixed, so no field's end can become the next one's start. */
function offerSignedBytes(offer: Omit<SecretImportOffer, 'signature'>): Uint8Array {
  return concatBytes(
    [
      OFFER_SIGNATURE_LABEL,
      String(offer.v),
      offer.importId,
      offer.daemonId,
      offer.identityKey,
      offer.publicKey,
      offer.expiresAt,
      offer.sourceDaemonId,
      offer.scope,
      String(offer.names.length),
      ...offer.names,
    ].map(field => lengthPrefixed(utf8Bytes(field))),
  );
}

/** The bundle header both AES-GCM tags authenticate: everything but the nonces and the ciphertexts. */
type BundleHeader = Omit<SealedSecretBundle, 'nonce' | 'ciphertext' | 'accounts'> & {
  readonly accounts?: SecretCloneAccountsAsk;
};

function bundleHeaderBytes(bundle: BundleHeader): Uint8Array {
  return concatBytes(
    [
      BUNDLE_HEADER_LABEL,
      String(bundle.v),
      bundle.importId,
      bundle.sourceDaemonId,
      bundle.targetDaemonId,
      bundle.expiresAt,
      bundle.names.join('\n'),
      bundle.ephemeralKey,
      // Whether there is an accounts part, which handles and whether seeds: a part cannot be added, dropped or retargeted.
      bundle.accounts === undefined
        ? ''
        : `${bundle.accounts.seeds ? 'seeds' : 'no-seeds'}\n${bundle.accounts.ids.join('\n')}`,
    ].map(field => lengthPrefixed(utf8Bytes(field))),
  );
}

/** The bytes the accounts part's tag authenticates: the whole header, then which part this is. */
const accountsPartAad = (header: BundleHeader): Uint8Array =>
  concatBytes([bundleHeaderBytes(header), lengthPrefixed(utf8Bytes(ACCOUNTS_PART_LABEL))]);

/** The accounts part's own key, expanded from the bundle key. */
async function accountsKey(crypto: CloneCrypto, key: Uint8Array, importId: SecretImportId): Promise<Uint8Array> {
  return await crypto.deriveKey(key, utf8Bytes(importId), ACCOUNTS_KEY_LABEL, AEAD_KEY_BYTES);
}

/** The one key both ends derive for one import: X25519, then HKDF salted with the import id. */
async function bundleKey(
  crypto: CloneCrypto,
  privateKey: PrivateKeyHandle,
  peerPublicKey: Uint8Array,
  importId: SecretImportId,
): Promise<Uint8Array | null> {
  const shared = await crypto.deriveSharedSecret(privateKey, peerPublicKey);
  if (shared === null) return null;
  return await crypto.deriveKey(shared, utf8Bytes(importId), BUNDLE_KEY_LABEL, AEAD_KEY_BYTES);
}

const identityUnavailable = (): SecretCloneError =>
  new SecretCloneError(
    'identity_unavailable',
    'this machine cannot read its own identity, so it cannot take part in copying secrets',
  );

async function ownDaemonId(source: SecretCloneIdentitySource): Promise<DaemonId> {
  const id = await source.daemonId();
  if (id === undefined) throw identityUnavailable();
  return id;
}

/**
 * What a copy leaves in the security log on each machine: the import id, the other machine, and handles and counts. NEVER a value.
 * Both ends name the same import id, so a copy that went somewhere unexpected is visible from either side.
 */
export interface CloneAuditRecord {
  readonly direction: 'export' | 'import';
  readonly importId: SecretImportId;
  /** The other machine's daemon id. */
  readonly peer: DaemonId;
  /** How many secrets travelled (their names are the secrets' own, and are not repeated here). */
  readonly secrets: number;
  /** The accounts that travelled (export) or were filed (import), by handle. */
  readonly accounts?: readonly string[];
  /** Import only: the accounts already held here, left exactly as they were. */
  readonly accountsSkipped?: number;
  /** Import only: the accounts' seeds travelled with them. */
  readonly seeds?: boolean;
  /** Import only, a copy that stopped part-way: the secrets read back as held, and the ones not held or that could not be read back (by name). */
  readonly secretsHeld?: readonly string[];
  readonly secretsNotConfirmed?: readonly string[];
  /** Import only: the accounts whose filing ended in an error that does not say whether they landed (by the handle they travelled under). */
  readonly accountsNotConfirmed?: readonly string[];
  /** Import only: the copy stopped part-way. Its `secrets` count is what was read back as held; `secretsNotConfirmed` are the rest. */
  readonly incomplete?: true;
}
export type CloneAudit = (record: CloneAuditRecord) => void;

/** The accounts part's provider, read when a copy needs it: `undefined` while Accounts is off or has not bound one. */
type CloneAccountsSource = () => SecretCloneAccounts | undefined;

/** Everything the TARGET needs. */
export interface SecretImportDependencies {
  readonly crypto: CloneCrypto;
  readonly identity: SecretCloneIdentitySource;
  /** Write-only: it can file a value and never hand one back. */
  readonly directory: SecretDirectory;
  readonly clock: Clock;
  /** Where the accounts part is filed. Absent: a bundle that carries one is refused, nothing filed. */
  readonly accounts?: CloneAccountsSource;
  readonly audit?: CloneAudit;
}

interface OpenImport {
  readonly offer: SecretImportOffer;
  /** The import's private half. It lives here, in memory, and dies with the import or with this daemon. */
  readonly privateKey: PrivateKeyHandle;
  readonly expiresAtMs: number;
}

/**
 * The TARGET's half: open an import, accept one bundle for it.
 *
 * IT HOLDS STATE, deliberately and only in memory, like the pairing service's live codes: an open import
 * is a private key with a five-minute life, and a key that outlived a restart on disk would be a key in
 * a backup. A restart therefore forgets every open import, which fails closed — the person opens another.
 */
export class SecretImportService {
  readonly #open = new Map<SecretImportId, OpenImport>();
  /** Imports already used, until they would have expired — so a replay is told so, not "unknown". */
  readonly #spent = new Map<SecretImportId, number>();

  constructor(private readonly deps: SecretImportDependencies) {}

  /**
   * Opens one import for ONE source and ONE selection: a fresh key pair, signed together with that source and those
   * names by this machine's identity, so the offer can be used for nothing else.
   */
  async open(request: SecretImportOpenRequest): Promise<SecretImportOffer> {
    const ownId = await ownDaemonId(this.deps.identity);
    if (request.sourceDaemonId === ownId)
      throw new SecretCloneError('same_machine', 'a machine cannot copy secrets to itself');
    const nowMs = Date.parse(this.deps.clock.now());
    this.#prune(nowMs);
    while (this.#open.size >= MAX_OPEN_SECRET_IMPORTS) {
      const oldest = this.#open.keys().next().value as SecretImportId;
      this.#open.delete(oldest);
    }
    const keys = await this.deps.crypto.generateEphemeralKeyPair();
    const expiresAtMs = nowMs + TTL_MS;
    const unsigned = {
      v: SECRET_CLONE_SCHEMA_VERSION,
      importId: `${IMPORT_ID_PREFIX}${toBase64Url(this.deps.crypto.randomBytes(IMPORT_ID_BYTES))}`,
      publicKey: toBase64Url(keys.publicKey),
      expiresAt: instantFromEpochMs(expiresAtMs),
      sourceDaemonId: request.sourceDaemonId,
      scope: SECRET_COPY_SCOPE,
      names: request.names,
    };
    const signed = await this.deps.identity.signOffer(unsigned);
    if (signed === undefined) throw identityUnavailable();
    const offer: SecretImportOffer = { ...unsigned, ...signed };
    this.#open.set(offer.importId, { offer, privateKey: keys.privateKey, expiresAtMs });
    return offer;
  }

  /**
   * The source an open import was opened for, or nothing when it is unknown, spent or out of time. The route asks it BEFORE
   * `complete`, so a passkey for the accounts it carries is claimed while the import is still unspent: a refused or cancelled
   * passkey leaves it usable until it expires. `complete` still judges everything itself.
   */
  pending(importId: SecretImportId): { readonly sourceDaemonId: DaemonId } | undefined {
    const open = this.#open.get(importId);
    if (open === undefined || this.#spent.has(importId) || open.expiresAtMs <= Date.parse(this.deps.clock.now()))
      return undefined;
    return { sourceDaemonId: open.offer.sourceDaemonId };
  }

  /**
   * Opens a bundle for one import and files what it holds.
   *
   * THE IMPORT IS SPENT BY THE ATTEMPT, not by its success: a target that let a tampered bundle be
   * retried against the same key would be an oracle somebody could query. Whatever happens below the
   * lookup, this import id is never accepted again.
   */
  async complete(importId: SecretImportId, bundle: SealedSecretBundle): Promise<SecretImportResult> {
    const nowMs = Date.parse(this.deps.clock.now());
    if (this.#spent.has(importId))
      throw new SecretCloneError('import_spent', 'this import was already used; open a new one to copy again');
    // Looked up BEFORE the sweep, so an import that has just run out is told so rather than "unknown".
    const open = this.#open.get(importId);
    this.#prune(nowMs);
    if (open === undefined)
      throw new SecretCloneError(
        'import_unknown',
        'this machine has no such import open: it timed out, or this machine restarted; open a new one',
      );
    this.#open.delete(importId);
    this.#spent.set(importId, open.expiresAtMs);
    if (open.expiresAtMs <= nowMs)
      throw new SecretCloneError('offer_expired', 'this import timed out before the secrets arrived; open a new one');
    const { entries, accounts } = await this.#openBundle(open, bundle);
    // Both parts are OPEN. The accounts part goes first: it is the larger, all-or-nothing change, so a refusal there leaves the
    // secrets unfiled too. BEFORE it, the secrets are checked to fit, so the one refusal a copy can still meet afterwards is a
    // store that fails on its own (and that is said exactly, `#fileSecretsAfter`).
    if (accounts !== undefined) await this.#checkRoom(entries);
    const filed =
      accounts === undefined ? undefined : await this.#fileAccounts(importId, bundle.sourceDaemonId, accounts, entries);
    const result =
      filed === undefined
        ? await this.#file(importId, bundle.sourceDaemonId, entries)
        : await this.#fileSecretsAfter(importId, bundle.sourceDaemonId, entries, filed);
    this.deps.audit?.({
      direction: 'import',
      importId,
      peer: bundle.sourceDaemonId,
      secrets: result.imported.length,
      ...(filed === undefined
        ? {}
        : {
            accounts: filed.filed.imported,
            accountsSkipped: filed.filed.skipped.length,
            seeds: filed.ask.seeds,
          }),
    });
    return filed === undefined ? result : { ...result, accounts: filed.filed };
  }

  /** Every secret fits, or nothing is filed at all. */
  async #checkRoom(entries: readonly [CloneableSecretName, string][]): Promise<void> {
    try {
      await this.deps.directory.roomFor(entries.map(([name]) => name));
    } catch (error) {
      if (error instanceof SecretStoreError)
        throw new SecretStoreError(error.failure, `${error.message}; nothing was copied`);
      throw error;
    }
  }

  /**
   * The secrets' write AFTER the accounts were filed. If it fails — whatever the class of the error — the accounts are on this
   * machine and the import is spent, so the failure is answered (and recorded, as the import's one summary record) with what was
   * filed and what is held, by name, and what to do next. It is never a plain failure.
   *
   * A `SecretStoreError` says its own fixed sentence; anything else (a raw `ENOSPC`, the kernel's damaged-store error) is
   * answered in fixed words, never its message, which can hold a path. The atomic write renames first and syncs the folder second,
   * so an error can arrive after the new file is in place: the names are READ BACK and the answer says which are held now, or that
   * they could not be confirmed when the read fails too.
   */
  async #fileSecretsAfter(
    importId: SecretImportId,
    sourceDaemonId: DaemonId,
    entries: readonly [CloneableSecretName, string][],
    filed: { readonly filed: CloneAccountsFiled; readonly ask: SecretCloneAccountsAsk },
  ): Promise<SecretImportResult> {
    try {
      return await this.#file(importId, sourceDaemonId, entries);
    } catch (error) {
      const why = error instanceof SecretStoreError ? error.message : STORE_WORDS;
      const names = entries.map(([name]) => name);
      const held = await this.#heldNow(names);
      const heldNames = held ?? [];
      const notHeld = names.filter(name => !heldNames.includes(name));
      this.deps.audit?.({
        direction: 'import',
        importId,
        peer: sourceDaemonId,
        secrets: heldNames.length,
        accounts: filed.filed.imported,
        accountsSkipped: filed.filed.skipped.length,
        seeds: filed.ask.seeds,
        secretsHeld: heldNames,
        secretsNotConfirmed: notHeld,
        incomplete: true,
      });
      const skipped = filed.filed.skipped.map(one => `${one.id} (held as ${one.as})`);
      // A copy of accounts alone carried no secret: there is nothing to confirm and nothing to copy again, so it says neither.
      const secrets =
        names.length === 0
          ? ''
          : held === undefined
            ? `Secrets that could not be confirmed: ${names.join(', ')}.`
            : [
                heldNames.length > 0 ? `Secrets held now: ${heldNames.join(', ')}.` : '',
                notHeld.length > 0
                  ? `Secrets not held: ${notHeld.join(', ')}. This import is spent: to finish, make a new copy of the secrets only.`
                  : 'Every secret is held, so none is left to copy.',
              ]
                .filter(part => part !== '')
                .join(' ');
      throw new SecretCloneError(
        'copy_incomplete',
        `This copy stopped part-way: ${why}. These accounts were filed on this machine: ${filed.filed.imported.join(', ') || 'none'}.${skipped.length === 0 ? '' : ` Skipped because this machine already held them: ${skipped.join(', ')}.`} ${secrets === '' ? '' : `${secrets}${held === undefined ? ' This import is spent: to finish, make a new copy of the secrets only.' : ''} `}Do not copy the accounts again.`,
        {
          accounts: {
            filed: filed.filed.imported,
            notConfirmed: [],
            skipped: filed.filed.skipped.map(one => ({ id: one.id, as: one.as })),
          },
          secrets: {
            held: named(heldNames),
            notHeld: held === undefined ? [] : named(notHeld),
            notConfirmed: held === undefined ? named(names) : [],
          },
        },
      );
    }
  }

  /** Which of these secrets this machine holds now, read back; `undefined` when it cannot be read. */
  async #heldNow(names: readonly string[]): Promise<readonly string[] | undefined> {
    try {
      const held = new Set<string>((await this.deps.directory.list()).map(summary => summary.name));
      return names.filter(name => held.has(name));
    } catch {
      return undefined;
    }
  }

  /** Files the opened accounts part through Accounts' hook; its answer is parsed, so only handles and the one reason come back. */
  async #fileAccounts(
    importId: SecretImportId,
    sourceDaemonId: DaemonId,
    part: OpenedAccounts,
    entries: readonly [CloneableSecretName, string][],
  ): Promise<{ readonly filed: CloneAccountsFiled; readonly ask: SecretCloneAccountsAsk }> {
    try {
      return {
        filed: CloneAccountsFiledSchema.parse(await part.provider.file(part.plaintext, part.ask)),
        ask: part.ask,
      };
    } catch (error) {
      if (error instanceof CloneAccountsRefused) throw refusalOfAccounts(error);
      throw this.#accountsNotConfirmed(importId, sourceDaemonId, part, entries);
    }
  }

  /**
   * Accounts' filing ended in an error that is not its own refusal (a failed atomic write, an unreadable answer). Accounts write
   * atomically too, so the accounts may or may not be there: they are named as NOT CONFIRMED, the secrets (not yet tried) as not
   * filed, the copy is recorded, and the person is told to look in Accounts. The error's own words are never used: a raw one can
   * hold a path.
   */
  #accountsNotConfirmed(
    importId: SecretImportId,
    sourceDaemonId: DaemonId,
    part: OpenedAccounts,
    entries: readonly [CloneableSecretName, string][],
  ): SecretCloneError {
    this.deps.audit?.({
      direction: 'import',
      importId,
      peer: sourceDaemonId,
      secrets: 0,
      seeds: part.ask.seeds,
      accountsNotConfirmed: part.ask.ids,
      secretsNotConfirmed: entries.map(([name]) => name),
      incomplete: true,
    });
    return new SecretCloneError(
      'copy_incomplete',
      `This copy stopped at the accounts: ${STORE_WORDS}. These accounts could not be confirmed: ${part.ask.ids.join(', ')}. No secrets were filed. This import is spent. Check Accounts on this machine to see which of them are here, then open a new import for what is missing and for the secrets.`,
      {
        accounts: { filed: [], notConfirmed: part.ask.ids, skipped: [] },
        secrets: { held: [], notHeld: entries.map(([name]) => name), notConfirmed: [] },
      },
    );
  }

  async #openBundle(open: OpenImport, bundle: SealedSecretBundle): Promise<OpenedBundle> {
    const { offer } = open;
    // A part this machine cannot file refuses the WHOLE bundle before anything is opened or filed.
    const provider = bundle.accounts === undefined ? undefined : this.deps.accounts?.();
    if (bundle.accounts !== undefined && provider === undefined)
      throw new SecretCloneError(
        'accounts_unavailable',
        'this bundle carries accounts and Accounts is off on this machine; turn it on, open a new import and copy again',
      );
    if (
      bundle.importId !== offer.importId ||
      bundle.targetDaemonId !== offer.daemonId ||
      bundle.sourceDaemonId !== offer.sourceDaemonId ||
      bundle.expiresAt !== offer.expiresAt ||
      bundle.names.join('\n') !== offer.names.join('\n')
    )
      throw new SecretCloneError(
        'bundle_invalid',
        'this bundle was sealed for another import, another machine or another selection',
      );
    const ephemeralKey = fromBase64UrlFixed(bundle.ephemeralKey, X25519_PUBLIC_KEY_BYTES);
    const nonce = fromBase64UrlFixed(bundle.nonce, AEAD_NONCE_BYTES);
    const ciphertext = fromBase64Url(bundle.ciphertext);
    const key =
      ephemeralKey === null ? null : await bundleKey(this.deps.crypto, open.privateKey, ephemeralKey, offer.importId);
    const plaintext =
      key === null || nonce === null || ciphertext === null
        ? null
        : await this.deps.crypto.open(key, nonce, bundleHeaderBytes(bundle), ciphertext);
    const text = plaintext === null ? null : utf8Text(plaintext);
    const parsed = text === null ? undefined : BundlePlaintextSchema.safeParse(parseJson(text));
    if (parsed === undefined || !parsed.success)
      throw new SecretCloneError('bundle_invalid', 'this bundle does not open for this import; nothing was copied');
    const names = parsed.data.entries.map(([name]) => name);
    if (names.join('\n') !== bundle.names.join('\n'))
      throw new SecretCloneError(
        'bundle_invalid',
        'this bundle does not hold the secrets it names; nothing was copied',
      );
    if (bundle.accounts === undefined || provider === undefined || key === null)
      return { entries: parsed.data.entries };
    const { nonce: partNonce, ciphertext: partCiphertext, ...ask } = bundle.accounts;
    const partNonceBytes = fromBase64UrlFixed(partNonce, AEAD_NONCE_BYTES);
    const partBytes = fromBase64Url(partCiphertext);
    const header: BundleHeader = { ...bundle, accounts: ask };
    const partPlaintext =
      partNonceBytes === null || partBytes === null
        ? null
        : await this.deps.crypto.open(
            await accountsKey(this.deps.crypto, key, offer.importId),
            partNonceBytes,
            accountsPartAad(header),
            partBytes,
          );
    if (partPlaintext === null)
      throw new SecretCloneError(
        'bundle_invalid',
        'this bundle’s accounts do not open for this import; nothing was copied',
      );
    return { entries: parsed.data.entries, accounts: { provider, plaintext: partPlaintext, ask } };
  }

  /**
   * Files every value this machine does not hold yet, after checking ALL of them fit — a half-copied set is
   * worse than none.
   *
   * A COPY ONLY ADDS (docs/secrets.md, "A key that is newer on the source"): a name this machine already holds
   * is never written — not its value, not its `updatedAt` — and comes back in `kept`. The check and the write
   * are one turn of the directory ({@link SecretDirectory.putMissing}), so a name that is created between this
   * import's start and its filing is kept too, and is reported as kept rather than as filed. Replacing a held
   * key is the person's own act, `fy secret set NAME`.
   */
  async #file(
    importId: SecretImportId,
    sourceDaemonId: DaemonId,
    entries: readonly [CloneableSecretName, string][],
  ): Promise<SecretImportResult> {
    const { stored, kept, at } = await this.deps.directory.putMissing(entries);
    return { importId, sourceDaemonId, imported: stored, ...(stored.length === 0 ? {} : { filedAt: at }), kept };
  }

  /** Forgets expired imports, and spent ids that could no longer be presented. */
  #prune(nowMs: number): void {
    for (const [id, open] of this.#open) if (open.expiresAtMs <= nowMs) this.#open.delete(id);
    for (const [id, expiresAtMs] of this.#spent) if (expiresAtMs <= nowMs) this.#spent.delete(id);
  }
}

/** What opening a bundle yields: the secrets, and the accounts part's opened bytes with the provider that files them. */
interface OpenedBundle {
  readonly entries: readonly [CloneableSecretName, string][];
  readonly accounts?: OpenedAccounts;
}
interface OpenedAccounts {
  readonly provider: SecretCloneAccounts;
  /** Opened ONCE, here, and handed to the provider that files it: it is never kept or returned. */
  readonly plaintext: Uint8Array;
  readonly ask: SecretCloneAccountsAsk;
}

/** An accounts failure as a copy's refusal: the provider's own sentence, a named refusal; anything else is a bug and stays one. */
function refusalOfAccounts(error: unknown): unknown {
  if (error instanceof CloneAccountsRefused) return new SecretCloneError(error.refusal, error.message);
  return error;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Everything the SOURCE needs. */
export interface SecretExportDependencies {
  readonly crypto: CloneCrypto;
  readonly identity: SecretCloneIdentitySource;
  /** THE SIXTH HOLDER. Read here; what leaves is ciphertext only another machine can open. */
  readonly vault: SecretVault;
  /** Serializes the durable source claim with every other write to the sealed vault. */
  readonly directory: SecretDirectory;
  readonly clock: Clock;
  /** Where the accounts part is sealed. Absent: a copy that asks for accounts is refused, nothing sealed. */
  readonly accounts?: CloneAccountsSource;
  readonly audit?: CloneAudit;
}

/**
 * The SOURCE's half: check an offer, seal the chosen values to it.
 *
 * The sealed vault remembers imports already claimed through their whole acceptance window, including restarts, so
 * ONE OFFER SEALS ONCE. What it decides is otherwise in the request and the vault. The passkey confirmation that must
 * precede it is the route's to demand (`mounts/secrets.ts`), because the boundary owns the step-up.
 */
export class SecretExportService {
  constructor(private readonly deps: SecretExportDependencies) {}

  /**
   * The target of ONE request, once the offer has been checked: its signature, that the key hashes to the daemon id it names,
   * its expiry, that the target is not this machine, that it was opened for this machine and for exactly these names. The route
   * names the target's id to the owner (and binds the passkey to them) before it seals, so what the owner approves, what
   * the digest covers and the key the bundle is sealed to are all read from the one offer that passed. Nothing is claimed or sealed.
   */
  async verifiedTarget(
    importId: SecretImportId,
    request: SecretExportRequest,
  ): Promise<{ readonly daemonId: DaemonId; readonly publicKey: string }> {
    await this.#checkOffer(importId, request);
    return { daemonId: request.offer.daemonId, publicKey: request.offer.publicKey };
  }

  /** Every check an offer must pass before anything is opened, claimed or sealed; answers this machine's id and the offer's key. */
  async #checkOffer(
    importId: SecretImportId,
    request: SecretExportRequest,
  ): Promise<{ readonly ownId: DaemonId; readonly offerKey: Uint8Array }> {
    const { offer, names } = request;
    const ownId = await ownDaemonId(this.deps.identity);
    if (offer.importId !== importId)
      throw new SecretCloneError('offer_invalid', 'the offer is for another import than the one asked for');
    if (offer.daemonId === ownId) throw new SecretCloneError('same_machine', 'a machine cannot copy secrets to itself');
    const offerKey = await this.#verifiedOfferKey(offer);
    // THE OFFER IS THE TARGET'S SIGNED WORD ON WHICH MACHINE MAY SEAL AND WHICH NAMES: this one is for no other.
    if (offer.sourceDaemonId !== ownId)
      throw new SecretCloneError('offer_invalid', 'the offer was opened for another machine than this one');
    if (names.join('\n') !== offer.names.join('\n'))
      throw new SecretCloneError('offer_invalid', 'the offer was opened for other secrets than the ones asked for');
    return { ownId, offerKey };
  }

  async seal(importId: SecretImportId, request: SecretExportRequest): Promise<SecretExportResponse> {
    const { offer, names, accounts: ask } = request;
    const { ownId, offerKey } = await this.#checkOffer(importId, request);
    // Before anything is opened or sealed, so nothing is half-sent.
    const provider = ask === undefined ? undefined : this.deps.accounts?.();
    if (ask !== undefined && provider === undefined)
      throw new SecretCloneError(
        'accounts_unavailable',
        'Accounts is off on this machine, so its accounts cannot be copied',
      );
    // The machine's secrets only: a project's or a ferret's value is never one that is copied to another machine.
    const values = lookupFor(await this.deps.vault.values(), {});
    const missing = names.filter(name => !values.has(name));
    if (missing.length > 0) throw new UnknownSecretError(missing);
    // Persist the claim before any bundle is sealed; the directory's write turn checks expiry and admits ONE winner.
    const claim = await this.deps.directory.claimExport(offer.importId, Date.parse(offer.expiresAt) + CLOCK_SKEW_MS);
    if (claim === 'expired')
      throw new SecretCloneError('offer_expired', 'the other machine’s import timed out; open a new one there');
    if (claim === 'spent')
      throw new SecretCloneError('import_spent', 'this import was already sealed for; open a new one to copy again');
    if (claim === 'full')
      throw new SecretCloneError('offer_invalid', 'too many copies are in flight; try again in a few minutes');
    const ephemeral = await this.deps.crypto.generateEphemeralKeyPair();
    const key = await bundleKey(this.deps.crypto, ephemeral.privateKey, offerKey, offer.importId);
    if (key === null) throw new SecretCloneError('offer_invalid', 'the offer carries a key no machine could hold');
    const header: BundleHeader = {
      v: SECRET_CLONE_SCHEMA_VERSION,
      importId: offer.importId,
      sourceDaemonId: ownId,
      targetDaemonId: offer.daemonId,
      expiresAt: offer.expiresAt,
      names,
      ephemeralKey: toBase64Url(ephemeral.publicKey),
      ...(ask === undefined ? {} : { accounts: ask }),
    };
    // THE ACCOUNTS PART: Accounts opens what was asked inside its own holder and hands back ciphertext made by THIS import's sealer.
    const part =
      provider === undefined || ask === undefined ? undefined : await this.#sealAccounts(provider, ask, header, key);
    const nonce = this.deps.crypto.randomBytes(AEAD_NONCE_BYTES);
    const plaintext = utf8Bytes(JSON.stringify({ entries: names.map(name => [name, values.get(name)]) }));
    const ciphertext = await this.deps.crypto.seal(key, nonce, bundleHeaderBytes(header), plaintext);
    this.deps.audit?.({
      direction: 'export',
      importId: offer.importId,
      peer: offer.daemonId,
      secrets: names.length,
      ...(ask === undefined ? {} : { accounts: ask.ids, seeds: ask.seeds }),
    });
    const { accounts: _asked, ...bundleHeader } = header;
    return {
      bundle: {
        ...bundleHeader,
        ...(part === undefined || ask === undefined ? {} : { accounts: { ...ask, ...part } }),
        nonce: toBase64Url(nonce),
        ciphertext: toBase64Url(ciphertext),
      },
      names,
      ...(ask === undefined ? {} : { accounts: ask.ids }),
    };
  }

  /**
   * Hands Accounts a sealer for THIS import only: it seals under a key expanded from the bundle key and authenticates the
   * header, it can be used once, and it has no way to open. What comes back is checked to be exactly what that sealer made, so a
   * provider cannot slip other bytes into the bundle.
   */
  async #sealAccounts(
    provider: SecretCloneAccounts,
    ask: SecretCloneAccountsAsk,
    header: BundleHeader,
    bundleKeyBytes: Uint8Array,
  ): Promise<SealedPart> {
    const { crypto } = this.deps;
    const partKey = await accountsKey(crypto, bundleKeyBytes, header.importId);
    const aad = accountsPartAad(header);
    let made: SealedPart | undefined;
    const sealer: CloneSealer = {
      seal: async bytes => {
        if (made !== undefined) throw new SecretCloneError('bundle_invalid', 'the accounts part is sealed once');
        const nonce = crypto.randomBytes(AEAD_NONCE_BYTES);
        made = { nonce: toBase64Url(nonce), ciphertext: toBase64Url(await crypto.seal(partKey, nonce, aad, bytes)) };
        return made;
      },
    };
    let answered: SealedPart;
    try {
      answered = await provider.seal(ask, sealer);
    } catch (error) {
      throw refusalOfAccounts(error);
    }
    if (made === undefined || answered.nonce !== made.nonce || answered.ciphertext !== made.ciphertext)
      throw new SecretCloneError('accounts_refused', 'Accounts did not seal the accounts part, so nothing was copied');
    return made;
  }

  /** The offer's X25519 key, once its signature, fingerprint and expiry hold. */
  async #verifiedOfferKey(offer: SecretImportOffer): Promise<Uint8Array> {
    const nowMs = Date.parse(this.deps.clock.now());
    const expiresAtMs = Date.parse(offer.expiresAt);
    if (expiresAtMs + CLOCK_SKEW_MS <= nowMs)
      throw new SecretCloneError('offer_expired', 'the other machine’s import timed out; open a new one there');
    if (expiresAtMs - nowMs > TTL_MS + CLOCK_SKEW_MS)
      throw new SecretCloneError('offer_invalid', 'the offer claims to stay open longer than any import does');
    const identityKey = fromBase64Url(offer.identityKey);
    const publicKey = fromBase64UrlFixed(offer.publicKey, X25519_PUBLIC_KEY_BYTES);
    const signature = fromBase64UrlFixed(offer.signature, ED25519_SIGNATURE_BYTES);
    const { signature: _signature, ...unsigned } = offer;
    const genuine =
      identityKey !== null &&
      publicKey !== null &&
      signature !== null &&
      (await publicKeyMatchesDaemonId(this.deps.crypto, identityKey, offer.daemonId)) &&
      (await this.deps.crypto.verifyEd25519(identityKey, signature, offerSignedBytes(unsigned)));
    if (!genuine || publicKey === null)
      throw new SecretCloneError('offer_invalid', 'the offer was not signed by the machine it names');
    return publicKey;
  }
}
