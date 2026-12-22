import { beforeAll, describe, it } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { WebCryptoCloneCrypto, type DaemonIdentity } from '@ferretry/std/sealing';
import should from 'should';
import {
  CloneableSecretNameSchema,
  CopyIncompleteFactsSchema,
  VaultFile,
  VaultKeyFile,
  type CloneSealer,
  type DaemonId,
  type SecretCloneAccounts,
} from '../../../../contract/index.ts';
import { FileSecretDocumentStore } from '../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import { kernelSealedFiles } from '../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { FileSecretKey, WebCryptoSecretCipher } from '../../../../daemon/adapters/secrets/webcrypto-secret-cipher.ts';
import {
  type CloneAuditRecord,
  SecretCloneError,
  SecretExportService,
  SecretImportService,
} from '../../../../daemon/lib/secrets/clone.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { cloneIdentity } from '../../../unit/daemon/support.ts';

/**
 * BLOCKER 3 of the review of #4121, through the REAL parts: a copy of accounts and secrets between two machines whose stores are
 * the real file store, over the kernel's real state port, over a disk that fails the way a real one does (a raw error out of
 * the atomic write, never a `SecretStoreError`). Nothing here replaces `putMissing`.
 */

const crypto_ = new WebCryptoCloneCrypto();
const HOME = '/home/fy';
const VALUE = 'sk-live-0123456789';
const ACCOUNTS_PLAINTEXT = 'accounts-plaintext-marker-9f2c';
/** What a real disk's error says: the errno and the PATH it was writing. Neither may reach an answer or a record. */
const DISK_SAYS = `ENOSPC: no space left on device, write '${HOME}/state/vault/vault.json.tmp-1'`;

let sourceIdentity: DaemonIdentity;
let targetIdentity: DaemonIdentity;

async function makeIdentity(): Promise<DaemonIdentity> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return await crypto_.importDaemonIdentity(
    ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join('\n'),
  );
}

beforeAll(async () => {
  [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
});

/** A disk that can be told to fail: the next write fails before it lands or after, and every read can fail. */
interface Disk {
  readonly fs: state.HostFs;
  readonly memory: state.MemoryHostFs;
  /** The next write fails; `unreadable` also makes every read fail from then on (the read-back). */
  failWrite(when: 'before' | 'after', unreadable?: boolean): void;
  /** Every read fails from now on. */
  failReads(): void;
}

function disk(): Disk {
  const memory = state.createMemoryHostFs();
  let write: 'before' | 'after' | undefined;
  let reads = false;
  let unreadable = false;
  const eio = (): Error => new Error(`EIO: i/o error, read '${HOME}/state/vault/vault.json'`);
  const fs: state.HostFs = {
    ...memory,
    async readText(path) {
      if (reads) throw eio();
      return await memory.readText(path);
    },
    async readBytes(path) {
      if (reads) throw eio();
      return await memory.readBytes(path);
    },
    async writeAtomic(path, data, mode) {
      const armed = write;
      write = undefined;
      if (armed !== undefined && unreadable) reads = true;
      if (armed === 'before') throw new Error(DISK_SAYS);
      await memory.writeAtomic(path, data, mode);
      // The atomic write renames first and syncs the folder second: an error can arrive after the new file is in place.
      if (armed === 'after') throw new Error(DISK_SAYS);
    },
  };
  return {
    fs,
    memory,
    failReads: () => {
      reads = true;
    },
    failWrite: (when, readsFail = false) => {
      write = when;
      unreadable = readsFail;
    },
  };
}

/** The target's Accounts, as the Vault sees it: it files through the same disk, so a failing disk fails it too. */
class DiskAccounts implements SecretCloneAccounts {
  filed: string[] = [];
  /** Runs once the accounts are filed, before the Vault is asked to file the secrets. */
  afterFile: (() => void) | undefined;
  constructor(
    private readonly fs: state.HostFs,
    private readonly writesDisk: boolean,
  ) {}
  async seal(ask: { ids: readonly string[] }, sealer: CloneSealer) {
    return await sealer.seal(new TextEncoder().encode(`${ACCOUNTS_PLAINTEXT}:${ask.ids.join(',')}`));
  }
  async file(_opened: Uint8Array, ask: { ids: readonly string[]; seeds: boolean }) {
    if (this.writesDisk) await this.fs.writeAtomic(`${HOME}/state/accounts/accounts.json`, '{}', 0o600);
    this.filed.push(...ask.ids);
    this.afterFile?.();
    return { imported: [...ask.ids], skipped: [] };
  }
}

interface World {
  readonly clock: { ms: number };
  readonly disk: Disk;
  readonly records: CloneAuditRecord[];
  readonly source: { readonly directory: SecretDirectory; readonly exports: SecretExportService };
  readonly target: { readonly directory: SecretDirectory; readonly imports: SecretImportService };
  readonly accounts: DiskAccounts;
}

function realStore(fs: state.HostFs, clock: Clock) {
  const files = kernelSealedFiles(
    state.createStatePort({ home: HOME, pluginId: 'vault', fs, files: [VaultFile, VaultKeyFile] }),
  );
  const documents = new FileSecretDocumentStore(files);
  const cipher = new WebCryptoSecretCipher(new FileSecretKey(files));
  return { directory: new SecretDirectory(documents, cipher, clock), vault: new SecretVault(documents, cipher) };
}

async function world(options: { accountsWriteDisk?: boolean } = {}): Promise<World> {
  const clock = { ms: Date.parse('2026-10-20T10:00:00.000Z') };
  const kernel = { now: () => new Date(clock.ms).toISOString() } as unknown as Clock;
  const sourceDisk = disk();
  const targetDisk = disk();
  const source = realStore(sourceDisk.fs, kernel);
  const target = realStore(targetDisk.fs, kernel);
  const records: CloneAuditRecord[] = [];
  const accounts = new DiskAccounts(targetDisk.fs, options.accountsWriteDisk === true);
  const sourceAccounts = new DiskAccounts(sourceDisk.fs, false);
  await source.directory.put('API_KEY' as never, VALUE);
  // The target already holds one secret, so its key file exists and the first write a copy makes is the document's.
  await target.directory.put('HELD_BEFORE' as never, 'held-value');
  return {
    clock,
    disk: targetDisk,
    records,
    accounts,
    source: {
      directory: source.directory,
      exports: new SecretExportService({
        crypto: crypto_,
        identity: cloneIdentity(crypto_, sourceIdentity),
        vault: source.vault,
        directory: source.directory,
        clock: kernel,
        accounts: () => sourceAccounts,
      }),
    },
    target: {
      directory: target.directory,
      imports: new SecretImportService({
        crypto: crypto_,
        identity: cloneIdentity(crypto_, targetIdentity),
        directory: target.directory,
        clock: kernel,
        accounts: () => accounts,
        audit: record => records.push(record),
      }),
    },
  };
}

const named = (...names: string[]) => names.map(name => CloneableSecretNameSchema.parse(name));
const ASK = { ids: ['GITHUB', 'GOOGLE'], seeds: false } as const;

/** One whole copy of accounts and the one secret, up to the point the target files it. */
async function bundleOf(w: World, withAccounts = true) {
  const offer = await w.target.imports.open({
    sourceDaemonId: sourceIdentity.daemonId as DaemonId,
    names: named('API_KEY'),
  });
  const { bundle } = await w.source.exports.seal(offer.importId, {
    offer,
    names: named('API_KEY'),
    ...(withAccounts ? { accounts: ASK } : {}),
  });
  return { offer, bundle };
}

async function failure(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the copy to fail');
}

/** No answer, record or log line may hold what the disk said, a path, or a value. */
function holdsNoPathOrValue(...parts: unknown[]): void {
  const text = parts.map(part => (typeof part === 'string' ? part : JSON.stringify(part))).join('\n');
  for (const leak of ['ENOSPC', 'EIO', HOME, 'vault.json', 'no space', VALUE, ACCOUNTS_PLAINTEXT])
    should(text).not.containEql(leak);
}

describe('a copy whose secrets write fails on a real disk after the accounts were filed', () => {
  it('answers copy_incomplete in fixed words, names what is held, and records the same, whatever the disk said', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');

    const error = await failure(w.target.imports.complete(offer.importId, bundle));

    should(error).be.instanceOf(SecretCloneError);
    should((error as SecretCloneError).refusal).equal('copy_incomplete');
    should(error.message).containEql('These accounts were filed on this machine: GITHUB, GOOGLE');
    should(error.message).containEql('Secrets not held: API_KEY');
    should(error.message).containEql('the secret store could not be written');
    should(error.message).containEql('make a new copy of the secrets only');
    should(error.message).containEql('Do not copy the accounts again');
    should(w.accounts.filed).deepEqual(['GITHUB', 'GOOGLE']);
    should(w.records.length).equal(1);
    should(w.records[0]).match({
      direction: 'import',
      importId: offer.importId,
      accounts: ['GITHUB', 'GOOGLE'],
      secrets: 0,
      secretsNotConfirmed: ['API_KEY'],
      incomplete: true,
    });
    holdsNoPathOrValue(error.message, w.records);
  });

  it('completes the copy with a new import of the secrets alone, and the same import stays spent', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');
    await failure(w.target.imports.complete(offer.importId, bundle));

    const spent = await failure(w.target.imports.complete(offer.importId, bundle));
    should((spent as SecretCloneError).refusal).equal('import_spent');

    const again = await bundleOf(w, false);
    const done = await w.target.imports.complete(again.offer.importId, again.bundle);

    should(done.imported).deepEqual(['API_KEY']);
    should(done.kept).deepEqual([]);
    should((await w.target.directory.list()).map(summary => summary.name)).containEql('API_KEY');
    should(w.accounts.filed).deepEqual(['GITHUB', 'GOOGLE']);
  });

  it('says the secret IS held when the error arrived after the new file was in place, and a retry keeps it', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('after');

    const error = await failure(w.target.imports.complete(offer.importId, bundle));

    should((error as SecretCloneError).refusal).equal('copy_incomplete');
    should(error.message).containEql('Secrets held now: API_KEY');
    should(error.message).not.containEql('Secrets not held');
    should(w.records[0]).match({
      accounts: ['GITHUB', 'GOOGLE'],
      secrets: 1,
      secretsHeld: ['API_KEY'],
      secretsNotConfirmed: [],
      incomplete: true,
    });
    holdsNoPathOrValue(error.message, w.records);

    const again = await bundleOf(w, false);
    const done = await w.target.imports.complete(again.offer.importId, again.bundle);
    should(done.imported).deepEqual([]);
    should(done.kept).deepEqual(['API_KEY']);
  });

  it('says "could not be confirmed" when the names cannot be read back either, and records them as not confirmed', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before', true);

    const error = await failure(w.target.imports.complete(offer.importId, bundle));

    should((error as SecretCloneError).refusal).equal('copy_incomplete');
    should(error.message).containEql('These accounts were filed on this machine: GITHUB, GOOGLE');
    should(error.message).containEql('could not be confirmed: API_KEY');
    should(error.message).not.containEql('Secrets not held');
    should(w.records[0]).match({
      accounts: ['GITHUB', 'GOOGLE'],
      secrets: 0,
      secretsNotConfirmed: ['API_KEY'],
      incomplete: true,
    });
    holdsNoPathOrValue(error.message, w.records);
  });

  it('answers a raw error from the ACCOUNTS write by name as not confirmed, with a record, never a bare 500', async () => {
    const w = await world({ accountsWriteDisk: true });
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');

    const error = await failure(w.target.imports.complete(offer.importId, bundle));

    should(error).be.instanceOf(SecretCloneError);
    should((error as SecretCloneError).refusal).equal('copy_incomplete');
    should(error.message).containEql('could not be confirmed: GITHUB, GOOGLE');
    should(error.message).containEql('No secrets were filed');
    should(error.message).containEql('Check Accounts');
    should(w.records.length).equal(1);
    should(w.records[0]).match({
      direction: 'import',
      importId: offer.importId,
      secrets: 0,
      accountsNotConfirmed: ['GITHUB', 'GOOGLE'],
      incomplete: true,
    });
    holdsNoPathOrValue(error.message, w.records);
  });
});

/** An accounts-only copy: no secret is named, so the offer and the bundle hold none. */
async function accountsOnlyBundle(w: World) {
  const offer = await w.target.imports.open({ sourceDaemonId: sourceIdentity.daemonId as DaemonId, names: [] });
  const { bundle } = await w.source.exports.seal(offer.importId, { offer, names: [], accounts: ASK });
  return { offer, bundle };
}

describe('an accounts-only copy whose vault cannot be read right after the accounts were filed', () => {
  it('does not talk about secrets it never carried: no empty list, no advice to copy secrets', async () => {
    const w = await world();
    const { offer, bundle } = await accountsOnlyBundle(w);
    w.accounts.afterFile = () => w.disk.failReads();

    const error = await failure(w.target.imports.complete(offer.importId, bundle));

    should((error as SecretCloneError).refusal).equal('copy_incomplete');
    should(error.message).containEql('These accounts were filed on this machine: GITHUB, GOOGLE');
    should(error.message).not.containEql('Secrets that could not be confirmed');
    should(error.message).not.containEql('secrets only');
    should(error.message).not.containEql('Secrets held');
    should(error.message).not.containEql('Secrets not held');
    should(error.message).not.containEql('Every secret is held');
    should(error.message).containEql('Do not copy the accounts again');
    holdsNoPathOrValue(w.records);
  });
});

const factsOf = (error: Error) => CopyIncompleteFactsSchema.parse((error as SecretCloneError).facts);

describe('a copy that stops part-way carries its facts beside the sentence', () => {
  it('names what was filed, what is held and what is not, as fields a screen can draw', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    should(factsOf(error)).deepEqual({
      accounts: { filed: ['GITHUB', 'GOOGLE'], notConfirmed: [], skipped: [] },
      secrets: { held: [], notHeld: ['API_KEY'], notConfirmed: [] },
    });
  });

  it('says a secret IS held when the error arrived after the new file was in place', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('after');
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    should(factsOf(error).secrets).deepEqual({ held: ['API_KEY'], notHeld: [], notConfirmed: [] });
  });

  it('names the secrets as not confirmed when they cannot be read back either', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before', true);
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    should(factsOf(error).secrets).deepEqual({ held: [], notHeld: [], notConfirmed: ['API_KEY'] });
  });

  it('names the accounts as not confirmed, and the secrets as not filed, when the accounts write ended in an error', async () => {
    const w = await world({ accountsWriteDisk: true });
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    should(factsOf(error)).deepEqual({
      accounts: { filed: [], notConfirmed: ['GITHUB', 'GOOGLE'], skipped: [] },
      secrets: { held: [], notHeld: ['API_KEY'], notConfirmed: [] },
    });
  });

  it('holds no disk error text, no path and no value', async () => {
    const w = await world();
    const { offer, bundle } = await bundleOf(w);
    w.disk.failWrite('before');
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    holdsNoPathOrValue(JSON.stringify((error as SecretCloneError).facts));
  });
});

describe('the facts are never cut: a copy at its largest names every secret', () => {
  it('carries every name of the largest copy this machine takes (255: it already holds one of 256), unshortened', async () => {
    const w = await world();
    const every = Array.from({ length: 254 }, (_, index) => `BULK_SECRET_${String(index).padStart(3, '0')}`);
    for (const name of every) await w.source.directory.put(name as never, VALUE);
    const all = ['API_KEY', ...every];
    const offer = await w.target.imports.open({
      sourceDaemonId: sourceIdentity.daemonId as DaemonId,
      names: named(...all),
    });
    const { bundle } = await w.source.exports.seal(offer.importId, { offer, names: named(...all), accounts: ASK });
    w.disk.failWrite('before');
    const error = await failure(w.target.imports.complete(offer.importId, bundle));
    const facts = factsOf(error);
    should(facts.secrets.notHeld).have.length(255);
    should(new Set(facts.secrets.notHeld).size).equal(255);
    // The sentence names the same 255: neither is shortened.
    should(error.message).containEql(`Secrets not held: ${all.join(', ')}.`);
  });
});
