/**
 * Fakes for the Vault's daemon tests (today's `tests/unit/runtime/mounts/support.ts` and `tests/unit/speedups/fakes.ts`,
 * the secret parts, copied).
 */
import type { ChildEnvironmentOpener } from '@ferretry/kernel/contract';
import {
  type CloneCrypto,
  type DaemonIdentity,
  concatBytes,
  lengthPrefixed,
  toBase64Url,
  utf8Bytes,
} from '@ferretry/std/sealing';
import type { SecretCloneIdentitySource } from '../../../daemon/lib/secrets/clone.ts';
import {
  type EveryTerminalDocument,
  limitsLoosen,
  type DaemonId,
  type OutboundHttpRequest,
  type SecretLimits,
  SecretLimitsSchema,
  type SecretName,
} from '../../../contract/index.ts';
import type { LimitsConfig } from '../../../daemon/adapters/secrets/config-secret-limits.ts';
import type { EveryTerminalStore } from '../../../daemon/lib/secrets/every-terminal.ts';
import type { OutboundOutcome, OutboundTransport, SecretValueSource } from '../../../daemon/lib/secrets/authorizer.ts';
import {
  type SecretChildOutcome,
  type SecretChildRunner,
  type SecretChildSpec,
  type SecretCipherPort,
  type SecretDocumentStore,
  SecretStoreError,
  type SecretVaultDocument,
} from '../../../daemon/lib/secrets/types.ts';

/** A cipher that reverses the text and files the name as the iv: enough to prove AAD and round trips. */
export class FakeSecretCipher implements SecretCipherPort {
  readonly algorithm = 'FAKE-REVERSED';

  async seal(name: SecretName, plaintext: string): Promise<{ readonly iv: string; readonly ciphertext: string }> {
    return { iv: name, ciphertext: [...plaintext].reverse().join('') };
  }

  async #open(name: SecretName, sealed: { readonly iv: string; readonly ciphertext: string }): Promise<string> {
    if (sealed.iv !== name) throw new SecretStoreError('undecipherable', `${name} was filed under ${sealed.iv}`);
    return [...sealed.ciphertext].reverse().join('');
  }

  async openAll(
    entries: Readonly<Record<SecretName, { readonly iv: string; readonly ciphertext: string }>>,
  ): Promise<ReadonlyMap<SecretName, string>> {
    const opened = new Map<SecretName, string>();
    for (const [name, sealed] of Object.entries(entries)) opened.set(name, await this.#open(name, sealed));
    return opened;
  }
}

export class MemorySecretDocuments implements SecretDocumentStore {
  private document: SecretVaultDocument | undefined;

  constructor(private readonly failure?: SecretStoreError) {}

  async read(): Promise<SecretVaultDocument | undefined> {
    if (this.failure !== undefined) throw this.failure;
    return this.document;
  }

  async write(document: SecretVaultDocument): Promise<void> {
    this.document = document;
  }
}

/**
 * Stands in for the kernel's spawn: it opens the environment handle exactly as the kernel's adapter does (with the
 * Vault's opener), then answers what `stdout` makes of it. `opened` is what the child would have been given.
 */
export class EchoSecretChildRunner implements SecretChildRunner {
  spec: SecretChildSpec | undefined;
  opened: Readonly<Record<string, string>> | undefined;

  constructor(
    private readonly opener: ChildEnvironmentOpener,
    private readonly stdout: (env: Readonly<Record<string, string>>) => string = env => JSON.stringify(env),
  ) {}

  async run(spec: SecretChildSpec): Promise<SecretChildOutcome> {
    this.spec = spec;
    this.opened = this.opener.open(spec.env) ?? {};
    return { outcome: 'exited', exitCode: 0, stdout: this.stdout(this.opened), stderr: '', truncated: false };
  }
}

export class FixedVault implements SecretValueSource {
  opened = 0;

  constructor(private readonly entries: Readonly<Record<string, string>> | Error = {}) {}

  async values(): Promise<ReadonlyMap<string, string>> {
    this.opened += 1;
    if (this.entries instanceof Error) throw this.entries;
    return new Map(Object.entries(this.entries));
  }
}

export class RecordingTransport implements OutboundTransport {
  readonly sent: OutboundHttpRequest[] = [];

  constructor(private readonly outcome: OutboundOutcome = { kind: 'completion', payload: { ok: true } }) {}

  async send(request: OutboundHttpRequest): Promise<OutboundOutcome> {
    this.sent.push(request);
    return this.outcome;
  }
}

/** The "In every terminal" marks, in memory: names only. `failure` makes every read and write raise (a damaged file). */
export class MemoryEveryTerminalStore implements EveryTerminalStore {
  document: EveryTerminalDocument | undefined;

  constructor(private failure?: Error) {}

  async read(): Promise<EveryTerminalDocument | undefined> {
    if (this.failure !== undefined) throw this.failure;
    return this.document;
  }

  async reset(): Promise<void> {
    this.document = { format: 1, names: [] };
    this.failure = undefined;
  }

  async update(change: (current: EveryTerminalDocument) => EveryTerminalDocument): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    this.document = change(this.document ?? { format: 1, names: [] });
  }
}

/** A config service of one collection that judges like the kernel: a widening is HELD and the tighter file stays in effect. */
export function fakeLimitsConfig(initial: Record<string, SecretLimits> = {}, broken: readonly string[] = []) {
  const inEffect = new Map(Object.entries(initial));
  const held = new Map<string, readonly string[]>();
  const written: string[] = [];
  const config: LimitsConfig = {
    collection: () => inEffect as unknown as ReadonlyMap<string, never>,
    fileState: (_def, name = '') => ({
      state: broken.includes(name) ? 'invalid' : held.has(name) ? 'held' : inEffect.has(name) ? 'valid' : 'absent',
      inEffect: inEffect.has(name),
      sentences: held.get(name) ?? [],
    }),
    write: async (_def, name = '', edit) => {
      const before = inEffect.get(name);
      const parsed =
        typeof edit === 'string'
          ? SecretLimitsSchema.parse(
              Object.fromEntries(
                edit
                  .split('\n')
                  .filter(Boolean)
                  .map(line => {
                    const [key, ...rest] = line.split(': ');
                    return [key, JSON.parse(rest.join(': '))];
                  }),
              ),
            )
          : SecretLimitsSchema.parse({ ...before, ...edit.patch });
      written.push(name);
      const widened = limitsLoosen(name, before, parsed);
      if (widened.length > 0) {
        held.set(name, widened);
        return { kind: 'held', etag: 'e', id: 'h', sentences: widened };
      }
      held.delete(name);
      inEffect.set(name, parsed);
      return { kind: 'written', etag: 'e', loosened: [] };
    },
  };
  return { config, inEffect, held, written };
}

/**
 * A clone identity source over a key pair held in the test, signing an offer the way the kernel's signer does (the secret-offer
 * label, every field length-prefixed). `undefined`: a machine that cannot read its own identity.
 */
export function cloneIdentity(crypto: CloneCrypto, identity: DaemonIdentity | undefined): SecretCloneIdentitySource {
  return {
    daemonId: async () => identity?.daemonId as DaemonId | undefined,
    signOffer: async fields => {
      if (identity === undefined) return undefined;
      const identityKey = toBase64Url(identity.publicKeySpki);
      const bytes = concatBytes(
        [
          'ferretry-secret-import-offer-v2',
          String(fields.v),
          fields.importId,
          identity.daemonId,
          identityKey,
          fields.publicKey,
          fields.expiresAt,
          fields.sourceDaemonId,
          fields.scope,
          String(fields.names.length),
          ...fields.names,
        ].map(field => lengthPrefixed(utf8Bytes(field))),
      );
      return {
        daemonId: identity.daemonId as DaemonId,
        identityKey,
        signature: toBase64Url(await crypto.signEd25519(identity.privateKey, bytes)),
      };
    },
  };
}
