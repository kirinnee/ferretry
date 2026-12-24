/**
 * The only thing in this daemon that opens a secret, and the only surface that changes one.
 *
 * TWO CLASSES ON PURPOSE, and the split is the security design rather than tidiness:
 *
 * - `SecretDirectory` is what a ROUTE is handed. It can list, replace and delete. It has no method
 *   that returns a value and no field it could reach one through, so "there is no API that returns a
 *   secret" is a fact about the type rather than a rule a reviewer has to check.
 * - `SecretVault` opens ciphertext. Exactly two things are given one — the redactor, which turns
 *   values into masks, and the use executor, which puts them in a child's environment and returns
 *   only that child's scrubbed output. Neither hands a value back to its caller.
 *
 * If a future change needs a vault somewhere else, that is the moment to re-derive the whole
 * property; adding a getter here quietly deletes it.
 */

import type { Clock } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { z } from 'zod';
import {
  MAX_SECRETS_PER_DAEMON,
  parseScopedKey,
  SecretImportIdSchema,
  type SecretName,
  type SecretSummary,
} from '../../../contract/index.ts';

import { KeyedMatcher } from './keyed-matcher.ts';
import { sealedIdentity } from './sealed-identity.ts';
import {
  MAX_SEALED_SECRET_IMPORTS,
  type SealedSecret,
  type SecretCipherPort,
  type SecretDocumentStore,
  SecretStoreError,
  type SecretVaultDocument,
} from './types.ts';

/** Not a valid secret name: this seal can never be listed, exported or resolved as a credential. */
const EXPORT_CLAIMS_CONTEXT = '!secret-copy-claims-v1';
const ExportClaimsSchema = z
  .record(SecretImportIdSchema, z.number().finite())
  .refine(claims => Object.keys(claims).length <= MAX_SEALED_SECRET_IMPORTS);

function parseExportClaims(text: string | undefined): Record<string, number> {
  try {
    return ExportClaimsSchema.parse(JSON.parse(text ?? ''));
  } catch {
    throw new SecretStoreError('unreadable', 'the vault holds an unreadable secret-copy claim ledger');
  }
}

/** The document a store that has never been written stands in for. */
function emptyDocument(cipher: string): SecretVaultDocument {
  return { format: 1, cipher, entries: {} };
}

/**
 * A document whose cipher this daemon does not implement is DAMAGED, not empty.
 *
 * A daemon that silently ignored an unknown cipher would report an empty store over entries it
 * simply cannot read, and the person would recreate every secret on top of them.
 */
function requireCipherMatch(document: SecretVaultDocument, algorithm: string): SecretVaultDocument {
  if (document.cipher !== algorithm)
    throw new SecretStoreError(
      'unreadable',
      `the vault was sealed with ${document.cipher}, which this daemon does not open`,
    );
  return document;
}

/**
 * Name and timestamps, sorted by name so a listing is stable between reads. The MACHINE's secrets only unless `scoped`:
 * a project's or a ferret's secret is not one a plugin's `names()` or a machine `has` may report, and its key is never a name.
 */
function summaries(document: SecretVaultDocument, scoped = false): readonly SecretSummary[] {
  return Object.entries(document.entries)
    .flatMap(([key, entry]) => {
      const parsed = parseScopedKey(key);
      if (parsed === undefined || (!scoped && parsed.target.scope !== 'machine')) return [];
      // The instants rest as the clock wrote them; the listing hands them back as the instants they are.
      return [
        {
          name: parsed.name,
          createdAt: entry.createdAt as Instant,
          updatedAt: entry.updatedAt as Instant,
          ...(parsed.target.scope === 'machine' ? {} : { scope: parsed.target.scope, scopeId: parsed.target.id }),
          ...(entry.kept === true ? { kept: true as const } : {}),
        },
      ];
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Which entries the store holds, by name, seal nonce and ciphertext: every write draws a fresh nonce, so any change moves it. */
function signatureOf(document: SecretVaultDocument | undefined): string {
  if (document === undefined) return 'none';
  return `${document.cipher}|${Object.entries(document.entries)
    .map(([name, entry]) => `${name}:${entry.iv}:${entry.ciphertext}`)
    .sort()
    .join('|')}`;
}

/**
 * The management surface: what exists, replacing one, removing one.
 *
 * There is deliberately no `get`. A value goes in and is never handed back — not to a route, not to
 * the CLI, not to a browser, not to a diagnostic. Replacing is the only edit, because a value is
 * opaque: there is nothing to show a person that they could sensibly amend.
 */
export class SecretDirectory {
  /**
   * The change in progress. Every change reads the whole document and writes it back, so two at once would
   * lose one: the second write would drop what the first added. Changes therefore take turns, over every
   * writer this instance is handed to (the routes, a paste, an import, an MCP sign-in refresh).
   */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SecretDocumentStore,
    private readonly cipher: SecretCipherPort,
    private readonly clock: Clock,
  ) {}

  /** What this MACHINE holds. Raises `SecretStoreError` when it cannot tell — never an empty list. */
  async list(): Promise<readonly SecretSummary[]> {
    return summaries(await this.document());
  }

  /** Every secret this daemon holds at every scope (the owner's screen and `fy secret ls`), each naming its scope. */
  async listAll(): Promise<readonly SecretSummary[]> {
    return summaries(await this.document(), true);
  }

  /** The owner taps Keep on a ferret's secret: it outlives the ferret. Nothing is opened. `false` when there is none. */
  async keep(key: SecretName): Promise<boolean> {
    return await this.inTurn(async () => {
      const document = await this.document();
      const entry = document.entries[key];
      if (entry === undefined || parseScopedKey(key)?.target.scope !== 'ferret') return false;
      await this.store.write({ ...document, entries: { ...document.entries, [key]: { ...entry, kept: true } } });
      return true;
    });
  }

  /** A ferret ended: its secrets go with it, except the ones the owner kept. Answers how many it removed. */
  async dropFerret(ferret: string): Promise<number> {
    return await this.inTurn(async () => {
      const document = await this.document();
      const gone = Object.entries(document.entries).filter(([key, entry]) => {
        const parsed = parseScopedKey(key);
        return parsed?.target.scope === 'ferret' && parsed.target.id === ferret && entry.kept !== true;
      });
      if (gone.length === 0) return 0;
      const doomed = new Set(gone.map(([key]) => key));
      await this.store.write({
        ...document,
        entries: Object.fromEntries(Object.entries(document.entries).filter(([key]) => !doomed.has(key))),
      });
      return gone.length;
    });
  }

  /**
   * Stores a value under a name, replacing whatever was there.
   *
   * `createdAt` SURVIVES a replacement: "this credential has existed since March and was rotated on
   * Tuesday" is two different facts, and collapsing them loses the one an operator audits by.
   */
  async put(name: SecretName, value: string): Promise<SecretSummary> {
    return await this.inTurn(async () => (await this.write(await this.document(), name, value)).summary);
  }

  /** {@link put}, only when the store holds none of that name: checked and written in ONE turn. Nothing when it does. */
  async putNew(name: SecretName, value: string): Promise<SecretSummary | undefined> {
    return await this.inTurn(async () => {
      const document = await this.document();
      return document.entries[name] === undefined ? (await this.write(document, name, value)).summary : undefined;
    });
  }

  /**
   * {@link put}, answering also the identity of THIS write (the entry's random seal nonce, not a secret): what a mint
   * ledger records so it can tell a later write by somebody else from this one.
   */
  async putIdentified(name: SecretName, value: string): Promise<string> {
    return await this.inTurn(async () => (await this.write(await this.document(), name, value)).write);
  }

  /**
   * CREATE-ONLY: stores a value under a name the store does NOT hold, checked and written in ONE turn, and answers the
   * identity of that write (as {@link putIdentified}) or `exists` and writes nothing. A held name keeps its value,
   * `createdAt` and `updatedAt` exactly as they were. What a plugin that imports a machine's own keys may do
   * (`permissions.createSecrets`): add a key, never replace one.
   */
  async putNewIdentified(
    name: SecretName,
    value: string,
    record?: (write: string) => Promise<void>,
    reuse?: (write: string) => Promise<boolean>,
  ): Promise<{ readonly kind: 'stored'; readonly write: string } | { readonly kind: 'exists' }> {
    return await this.inTurn(async () => {
      const document = await this.document();
      const existing = document.entries[name];
      if (existing !== undefined) {
        if (reuse !== undefined && (await reuse(existing.iv))) return { kind: 'stored' as const, write: existing.iv };
        return { kind: 'exists' as const };
      }
      const written = await this.write(document, name, value, record);
      return { kind: 'stored' as const, write: written.write };
    });
  }

  /** The identity of the write that produced a name's current value, or nothing when it holds none. */
  async writeIdentity(name: SecretName): Promise<string | undefined> {
    return (await this.document()).entries[name]?.iv;
  }

  /**
   * Stores a value only if the name still holds one exactly when `exists` says, checked and written in one
   * turn: what a paste the owner allowed as "new" (or as "replaces") needs, so it can never overwrite a value
   * that arrived after the card was drawn. Says what it found without writing: `changed`, `full`, or
   * `unreadable` when the store cannot be read. A failure while WRITING still raises, because then the value
   * may or may not be there.
   *
   * `proceed` is asked INSIDE the turn, after every check above and immediately before the write, so what it
   * decides is true at the moment of committing and not merely when the write was queued (a secure paste asks
   * whether its copy is still the live capture). A sentence refuses: nothing is written and it comes back as
   * `refused`. It never sees the value.
   */
  async putIf(
    name: SecretName,
    value: string,
    exists: boolean,
    proceed?: () => Promise<string | undefined>,
  ): Promise<'stored' | 'changed' | 'full' | 'unreadable' | 'refused'> {
    return await this.inTurn(async () => {
      let document: SecretVaultDocument;
      try {
        document = await this.document();
      } catch {
        return 'unreadable';
      }
      if ((document.entries[name] !== undefined) !== exists) return 'changed';
      if (!exists && Object.keys(document.entries).length >= MAX_SECRETS_PER_DAEMON) return 'full';
      if (proceed !== undefined && (await proceed()) !== undefined) return 'refused';
      await this.write(document, name, value);
      return 'stored';
    });
  }

  /**
   * Stores each value whose name the store does NOT hold, and leaves every name it does hold exactly as it is
   * — value, `createdAt` and `updatedAt` all untouched. Checked and written in ONE turn and ONE document
   * write, so a name that arrives between a caller's own `list()` and this call is kept rather than
   * overwritten, and the batch is all or nothing: when the names that are missing would take the store past
   * its limit, it raises `full` and writes nothing. Answers which names it stored, which it kept, and the instant it
   * stored them at (each stored entry's `createdAt` and `updatedAt`).
   *
   * What a copy from another machine needs (docs/secrets.md): it can add a key, never replace one.
   */
  async putMissing<Name extends SecretName>(
    entries: readonly (readonly [Name, string])[],
  ): Promise<{ readonly stored: readonly Name[]; readonly kept: readonly Name[]; readonly at: Instant }> {
    // A name given twice is stored once, with the first value.
    const wanted = new Map<Name, string>();
    for (const [name, value] of entries) if (!wanted.has(name)) wanted.set(name, value);
    return await this.inTurn(async () => {
      const document = await this.document();
      const missing = [...wanted].filter(([name]) => document.entries[name] === undefined);
      if (Object.keys(document.entries).length + missing.length > MAX_SECRETS_PER_DAEMON)
        throw new SecretStoreError('full', `this daemon already holds ${MAX_SECRETS_PER_DAEMON} secrets`);
      const at = this.clock.now();
      const sealed = await Promise.all(
        missing.map(
          async ([name, value]): Promise<readonly [Name, SealedSecret]> => [
            name,
            { ...(await this.cipher.seal(name, value)), createdAt: at, updatedAt: at },
          ],
        ),
      );
      if (sealed.length > 0)
        await this.store.write({ ...document, entries: { ...document.entries, ...Object.fromEntries(sealed) } });
      const stored = new Set(sealed.map(([name]) => name));
      return {
        at,
        stored: [...wanted.keys()].filter(name => stored.has(name)),
        kept: [...wanted.keys()].filter(name => !stored.has(name)),
      };
    });
  }

  /**
   * Whether these names would all fit: refuses (`full`, or the store's own failure) exactly as {@link putMissing} would, and
   * writes nothing. A copy that carries accounts asks it BEFORE filing them, so a refusal here leaves the machine untouched.
   */
  async roomFor(names: readonly SecretName[]): Promise<void> {
    await this.inTurn(async () => {
      const document = await this.document();
      const missing = new Set(names.filter(name => document.entries[name] === undefined));
      if (Object.keys(document.entries).length + missing.size > MAX_SECRETS_PER_DAEMON)
        throw new SecretStoreError('full', `this daemon already holds ${MAX_SECRETS_PER_DAEMON} secrets`);
    });
  }

  /**
   * Claims one source offer durably BEFORE sealing its bundle. The ledger is a separate authenticated seal, never
   * a secret entry. It shares the directory's write turn so a concurrent secret change cannot erase a claim, and
   * concurrent exports cannot both win. Only expired records are pruned; a full live ledger refuses new claims.
   */
  async claimExport(importId: string, acceptedUntilMs: number): Promise<'claimed' | 'spent' | 'expired' | 'full'> {
    return await this.inTurn(async () => {
      const document = await this.document();
      const claims =
        document.exportClaims === undefined
          ? {}
          : parseExportClaims(
              (await this.cipher.openAll({ [EXPORT_CLAIMS_CONTEXT]: document.exportClaims })).get(
                EXPORT_CLAIMS_CONTEXT,
              ),
            );
      const nowMs = Date.parse(this.clock.now());
      // Recheck INSIDE the write turn, after every read/open await: a request may have waited past its expiry.
      if (acceptedUntilMs <= nowMs) return 'expired';
      const live = Object.fromEntries(Object.entries(claims).filter(([, until]) => until > nowMs));
      if (Object.hasOwn(live, importId)) return 'spent';
      if (Object.keys(live).length >= MAX_SEALED_SECRET_IMPORTS) return 'full';
      const exportClaims = await this.cipher.seal(
        EXPORT_CLAIMS_CONTEXT,
        JSON.stringify({ ...live, [importId]: acceptedUntilMs }),
      );
      if (acceptedUntilMs <= Date.parse(this.clock.now())) return 'expired';
      await this.store.write({ ...document, exportClaims });
      return 'claimed';
    });
  }

  private async write(
    document: SecretVaultDocument,
    name: SecretName,
    value: string,
    record?: (write: string) => Promise<void>,
  ): Promise<{ readonly summary: SecretSummary; readonly write: string }> {
    const existing = document.entries[name];
    if (existing === undefined && Object.keys(document.entries).length >= MAX_SECRETS_PER_DAEMON)
      throw new SecretStoreError('full', `this daemon already holds ${MAX_SECRETS_PER_DAEMON} secrets`);
    const at = this.clock.now();
    const sealed: SealedSecret = {
      ...(await this.cipher.seal(name, value)),
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      // Replacing a kept ferret secret's value keeps it kept: Keep is the owner's word about the secret, not the value.
      ...(existing?.kept === true ? { kept: true as const } : {}),
    };
    // The caller's ownership record commits first, while all value writers still share this same turn.
    await record?.(sealed.iv);
    await this.store.write({ ...document, entries: { ...document.entries, [name]: sealed } });
    return {
      summary: { name, createdAt: sealed.createdAt as Instant, updatedAt: sealed.updatedAt as Instant },
      write: sealed.iv,
    };
  }

  /** Removes a secret. Answers whether there was one, so a caller can report an honest 404. */
  async remove(name: SecretName): Promise<boolean> {
    return await this.inTurn(async () => {
      const document = await this.document();
      if (document.entries[name] === undefined) return false;
      const { [name]: _removed, ...rest } = document.entries;
      await this.store.write({ ...document, entries: rest });
      return true;
    });
  }

  /** Runs one change after the one before it settles, whether that one succeeded or not. */
  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work, work);
    this.turn = run.catch(() => undefined);
    return await run;
  }

  private async document(): Promise<SecretVaultDocument> {
    const stored = await this.store.read();
    if (stored === undefined) return emptyDocument(this.cipher.algorithm);
    return requireCipherMatch(stored, this.cipher.algorithm);
  }
}

/**
 * The plaintext side. Nothing that is handed one of these returns what it read.
 *
 * TWO DIFFERENT LIFETIMES, on purpose:
 * - {@link values} and {@link openEntry} (a launch, an export, a `${secret:NAME}` lookup) decrypt on EVERY use and keep
 *   nothing: a value is open exactly as long as the child it is injected into.
 * - {@link matcher} (masking) decrypts ONCE per vault version into a `KeyedMatcher` that holds keyed digests and no
 *   plaintext, and every read shares it. This replaces "nothing is retained" for the vault only (owner decision Q1);
 *   the digests are the retained thing, and what they let a heap-holder learn is written in `keyed-matcher.ts`.
 *
 * A VERSION is whatever the store says changed: a tracked store (the file store) counts its writes and costs masking
 * no disk read; an untracked one is read and compared by the seal nonces of its entries (each write draws a fresh one).
 */
export class SecretVault {
  private cache: { readonly version: string; readonly matcher: KeyedMatcher } | undefined;
  private building: { readonly version: string; readonly pending: Promise<KeyedMatcher> } | undefined;
  private saved:
    | { readonly version: number | undefined; readonly signature: string; readonly identity: string }
    | undefined;

  constructor(
    private readonly store: SecretDocumentStore,
    private readonly cipher: SecretCipherPort,
  ) {}

  /**
   * Every secret this daemon holds, opened.
   *
   * A store that has never been written answers an EMPTY map, which is a fact. A store that is
   * damaged raises, because the caller — redaction, or a launch — must not proceed believing there
   * are no values to mask or to inject.
   */
  async values(): Promise<ReadonlyMap<SecretName, string>> {
    const stored = await this.store.read();
    if (stored === undefined) return new Map();
    return await this.cipher.openAll(requireCipherMatch(stored, this.cipher.algorithm).entries);
  }

  /**
   * The durable identity of the SAVED secrets ({@link sealedIdentity}): a digest of the sorted sealed entries, so it changes whenever one is
   * added, changed or deleted by ANY writer and is the same after a restart of the daemon. Nothing typed and nothing a provider contributes
   * is in it, and it holds ciphertext only (it may be written to a file). A store that is damaged raises, as {@link values}.
   */
  async savedVersion(): Promise<string> {
    if (this.store.identity !== undefined) return await this.store.identity();
    const version = this.store.version?.();
    if (version !== undefined && this.saved?.version === version) return this.saved.identity;
    const document = await this.store.read();
    const signature = signatureOf(document);
    const identity =
      this.saved?.signature === signature ? this.saved.identity : sealedIdentity(document?.entries ?? {});
    // Stores without a durable port are compared on load; an unchanged document is never hashed again.
    this.saved = { version, signature, identity };
    return identity;
  }

  /**
   * The matcher over every secret this daemon holds, built once per vault version and shared by every read. A store that
   * has never been written answers a matcher that finds nothing, which is a fact. A store that is damaged raises (and
   * nothing is cached), because masking must not proceed believing there are no values to hide.
   */
  async matcher(): Promise<KeyedMatcher> {
    const tracked = this.store.version?.();
    const document = tracked === undefined ? await this.store.read() : undefined;
    const version = tracked !== undefined ? `w${tracked}` : signatureOf(document);
    if (this.cache?.version === version) return this.cache.matcher;
    if (this.building?.version === version) return await this.building.pending;
    const pending = (async (): Promise<KeyedMatcher> => {
      const stored = tracked === undefined ? document : await this.store.read();
      const built =
        stored === undefined
          ? await KeyedMatcher.build(new Map())
          : await KeyedMatcher.build(
              await this.cipher.openAll(requireCipherMatch(stored, this.cipher.algorithm).entries),
            );
      this.cache = { version, matcher: built };
      return built;
    })();
    const building = { version, pending };
    this.building = building;
    try {
      return await pending;
    } finally {
      if (this.building === building) this.building = undefined;
    }
  }

  /**
   * ONE entry, opened from ONE reading of the document, with the identity of THAT entry's write (its seal nonce). What
   * a caller authorizes by the identity is exactly what it then holds: a write that lands after this read cannot make
   * the identity belong to one value and the value to another. Nothing but this entry is opened. `undefined` when
   * the name is not held; a store that cannot be opened raises, as {@link values}.
   */
  async openEntry(name: SecretName): Promise<{ readonly write: string; readonly value: string } | undefined> {
    const stored = await this.store.read();
    if (stored === undefined) return undefined;
    const entry = requireCipherMatch(stored, this.cipher.algorithm).entries[name];
    if (entry === undefined) return undefined;
    const value = (await this.cipher.openAll({ [name]: entry } as Record<SecretName, SealedSecret>)).get(name);
    return value === undefined ? undefined : { write: entry.iv, value };
  }
}
