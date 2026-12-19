import { describe, it } from 'bun:test';
import should from 'should';
import {
  FileSecretDocumentStore,
  parseVaultDocument,
} from '../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import type { SealedFiles } from '../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { EphemeralAwareRedactor } from '../../../../daemon/lib/inputs/ephemeral-redactor.ts';
import { DeclaredMaskSource } from '../../../../daemon/lib/secrets/mask-source.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { combinedValues, SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';
import { savedRedaction } from '../../../../daemon/lib/secrets/saved-redaction.ts';
import { sealedIdentity } from '../../../../daemon/lib/secrets/sealed-identity.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import type { Clock } from '@ferretry/kernel/contract';
import { FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const SAVED = 'saved-secret-value-0123456789';
const TYPED = 'typed-value-for-a-ferret-9876';
const LOGIN = 'Zq7hunterPassword9XkW';
const SEED = 'JBSWY3DPEHPK3PXPseedvalue';
const EMPTY = sealedIdentity({});

/** The sealed files of one state home, in memory: a second store over the same object is a restart of the daemon. */
const homeOf = (): SealedFiles & { text: Map<string, string> } => {
  // The key file exists (the real store refuses ciphertext without one); the fake cipher never reads it.
  const text = new Map<string, string>([['key', 'k']]);
  return {
    text,
    readText: async file => text.get(file),
    writeText: async (file, body) => {
      text.set(file, body);
    },
  };
};

/** What Accounts holds: its saved logins and seeds, by label, and the identity it names them by (a digest of its sealed entries). */
const accountsOf = (initial: Record<string, string> = {}) => {
  const state = { values: new Map(Object.entries(initial)), identity: 'accounts-0' };
  const source = new DeclaredMaskSource(() => ({
    values: async () => state.values,
    durableValues: async () => state.values,
    identity: async () => state.identity,
  }));
  return { state, source };
};

/** The vault as the daemon composes it: a file store over `files`, the directory that writes it, and the redaction an index is handed. */
const daemonOver = (files: SealedFiles, held: EphemeralValues, accounts = accountsOf()) => {
  const store = new FileSecretDocumentStore(files);
  const cipher = new FakeSecretCipher();
  const vault = new SecretVault(store, cipher);
  const directory = new SecretDirectory(store, cipher, CLOCK);
  const sources = combinedValues(vault, accounts.source);
  const durable = combinedValues(vault, { values: async () => await accounts.source.durableValues() });
  const redaction = new VaultRedaction(
    sources,
    scrub => new EphemeralAwareRedactor(new SecretRedactor(sources), held).scope(scrub),
    savedRedaction(durable, { vault, contributed: accounts.source }),
  );
  return { store, vault, directory, redaction, accounts };
};

describe('the durable identity of the saved secrets', () => {
  it('should be the identity of the empty set before anything is saved, then move on EVERY write', async () => {
    const files = homeOf();
    const { store, directory } = daemonOver(files, new EphemeralValues({ now: () => 1 }));
    should(await store.identity()).equal(EMPTY);
    await directory.put('ALPHA', SAVED);
    const first = await store.identity();
    should(first).not.equal(EMPTY);
    await directory.put('BETA', 'another-secret-value-4567');
    const second = await store.identity();
    should(second).not.equal(first);
    should(await directory.remove('BETA')).equal(true);
    should(await store.identity()).equal(first);
  });

  it('should be the same after a restart of the daemon and hold ciphertext only', async () => {
    const files = homeOf();
    const held = new EphemeralValues({ now: () => 1 });
    const before = daemonOver(files, held);
    await before.directory.put('ALPHA', SAVED);
    const named = await before.vault.savedVersion();
    const after = daemonOver(files, held);
    should(await after.vault.savedVersion()).equal(named);
    should(files.text.get('vault') ?? '').not.containEql(SAVED);
    should(named).not.containEql(SAVED);
    // The document carries no counter or token of its own: the identity is read from the entries.
    should(JSON.parse(files.text.get('vault') ?? '{}').revision).be.undefined();
  });

  it('should leave the identity unknown while a write is in flight and after one that fails, so the next read asks the file', async () => {
    const files = homeOf();
    const { store, directory } = daemonOver(files, new EphemeralValues({ now: () => 1 }));
    await directory.put('ALPHA', SAVED);
    const settled = await store.identity();
    const write = files.writeText;
    files.writeText = async () => {
      throw new Error('disk full');
    };
    await should(directory.put('BETA', 'another-secret-value-4567')).be.rejected();
    files.writeText = write;
    should(await store.identity()).equal(settled);
  });

  it('should be computed once per load: a second ask reads nothing', async () => {
    const files = homeOf();
    const { store, directory } = daemonOver(files, new EphemeralValues({ now: () => 1 }));
    await directory.put('ALPHA', SAVED);
    const fresh = new FileSecretDocumentStore(files);
    const named = await fresh.identity();
    const read = files.readText;
    files.readText = async () => {
      throw new Error('the file was read again');
    };
    should(await fresh.identity()).equal(named);
    files.readText = read;
    should(store).be.ok();
  });

  it('should read a document that carries a stray revision field as its entries alone', () => {
    const base = { format: 1, cipher: 'FAKE-REVERSED', entries: {} };
    should(parseVaultDocument(JSON.stringify({ ...base, revision: 'r1' }))).deepEqual(base);
  });

  it('should change when an OLDER binary changes the document after a rollback, whatever fields it writes: one removed AND one added', async () => {
    const files = homeOf();
    const held = new EphemeralValues({ now: () => 1 });
    const upgraded = daemonOver(files, held);
    await upgraded.directory.put('ALPHA', SAVED);
    await upgraded.directory.put('BETA', 'another-secret-value-4567');
    const before = await upgraded.vault.savedVersion();
    // The previous binary writes the document in its own format (no revision field at all): BETA is gone and GAMMA is new.
    const document = JSON.parse(files.text.get('vault') ?? '{}');
    delete document.entries.BETA;
    document.entries.GAMMA = { ...document.entries.ALPHA, ciphertext: 'Z2FtbWE=' };
    files.text.set('vault', JSON.stringify(document));
    const restarted = daemonOver(files, held);
    should(await restarted.vault.savedVersion()).not.equal(before);
    // A restart with no change at all names the same set.
    should(await daemonOver(files, held).vault.savedVersion()).equal(await restarted.vault.savedVersion());
  });

  it('should name a store with no identity by what it holds: the same while nothing is saved, another once something is', async () => {
    const documents = new MemorySecretDocuments();
    const vault = new SecretVault(documents, new FakeSecretCipher());
    const directory = new SecretDirectory(documents, new FakeSecretCipher(), CLOCK);
    const none = await vault.savedVersion();
    should(none).equal(EMPTY);
    should(await vault.savedVersion()).equal(none);
    await directory.put('ALPHA', SAVED);
    const one = await vault.savedVersion();
    should(one).not.equal(none);
    should(one).not.containEql(SAVED);
  });
});

describe('the sealed identity', () => {
  it('should not depend on the order of the entries and should tell a name, a nonce and a ciphertext apart', () => {
    const a = { iv: 'i1', ciphertext: 'c1' };
    const b = { iv: 'i2', ciphertext: 'c2' };
    should(sealedIdentity({ A: a, B: b })).equal(sealedIdentity({ B: b, A: a }));
    should(sealedIdentity({ A: a, B: b })).not.equal(sealedIdentity({ A: b, B: a }));
    should(sealedIdentity({ A: a })).not.equal(sealedIdentity({ A: { ...a, ciphertext: 'c3' } }));
    should(sealedIdentity({ A: a })).not.equal(sealedIdentity({ A: { ...a, iv: 'i3' } }));
    should(sealedIdentity({ A: a })).not.equal(sealedIdentity({ AA: a }));
  });
});

describe('the redaction an index is handed, composed as the daemon composes it (the real VaultRedaction with typed values)', () => {
  it('should not move when a value is typed, when it expires, or when the daemon restarts, and move when a saved secret does', async () => {
    let now = 1;
    const held = new EphemeralValues({ now: () => now });
    const files = homeOf();
    const first = daemonOver(files, held);
    await first.directory.put('ALPHA', SAVED);
    const named = await first.redaction.saved?.version();
    held.hold('some-session', TYPED, 'A7', 600);
    should(await first.redaction.saved?.version()).equal(named);
    now = 10_000_000;
    should(await first.redaction.saved?.version()).equal(named);
    should(await daemonOver(files, held).redaction.saved?.version()).equal(named);
    await first.directory.put('BETA', 'another-secret-value-4567');
    should(await first.redaction.saved?.version()).not.equal(named);
  });

  it('should move when Accounts saves, changes or deletes a login, and not when nothing in either store changed', async () => {
    const held = new EphemeralValues({ now: () => 1 });
    const accounts = accountsOf();
    const { redaction } = daemonOver(homeOf(), held, accounts);
    const named = await redaction.saved?.version();
    should(await redaction.saved?.version()).equal(named);
    accounts.state.identity = 'accounts-1';
    const moved = await redaction.saved?.version();
    should(moved).not.equal(named);
    should(moved).not.containEql('accounts-1');
  });

  it('should mask the saved secrets AND the saved logins and seeds in the index view, and a typed value only in the live scope', async () => {
    const held = new EphemeralValues({ now: () => 1 });
    const accounts = accountsOf({ 'login:L1:password': LOGIN, '2fa:L1': SEED });
    const { directory, redaction } = daemonOver(homeOf(), held, accounts);
    await directory.put('ALPHA', SAVED);
    held.hold('some-session', TYPED, 'A7', 600);
    const text = `saved ${SAVED} login ${LOGIN} seed ${SEED} typed ${TYPED} end`;
    const indexed = await redaction.saved?.read(scope => scope.text(text));
    const live = await redaction.read(scope => scope.text(text));
    should(indexed).not.containEql(SAVED);
    should(indexed).not.containEql(LOGIN);
    should(indexed).not.containEql(SEED);
    should(indexed).containEql(TYPED);
    for (const value of [SAVED, LOGIN, SEED, TYPED]) should(live).not.containEql(value);
  });

  it('should fail closed when the store cannot be read', async () => {
    const sources = combinedValues({ values: async () => new Map<string, string>() });
    const contributed = { identity: async () => 'accounts' };
    const bad = savedRedaction(sources, {
      vault: {
        savedVersion: async () => {
          throw new Error('vault.json is damaged');
        },
      },
      contributed,
    });
    await should(bad.version()).be.rejectedWith('vault.json is damaged');
  });

  it('should fail closed when a declared Accounts source is unavailable: no identity and no masks', async () => {
    const held = new EphemeralValues({ now: () => 1 });
    const files = homeOf();
    let provider: 'unavailable' | { values(): Promise<ReadonlyMap<string, string>>; identity(): Promise<string> } =
      'unavailable';
    const source = new DeclaredMaskSource(() => provider);
    const store = new FileSecretDocumentStore(files);
    const vault = new SecretVault(store, new FakeSecretCipher());
    const sources = combinedValues(vault, source);
    const redaction = new VaultRedaction(
      sources,
      scrub => new EphemeralAwareRedactor(new SecretRedactor(sources), held).scope(scrub),
      savedRedaction(sources, { vault, contributed: source }),
    );
    await should(redaction.saved?.version() ?? Promise.resolve('')).be.rejectedWith('mask source unavailable');
    await should(redaction.saved?.read(scope => scope.text(LOGIN)) ?? Promise.resolve('')).be.rejectedWith(
      'mask source unavailable',
    );
    provider = { values: async () => new Map([['login:L1:password', LOGIN]]), identity: async () => 'accounts-0' };
    should(await redaction.saved?.read(scope => scope.text(LOGIN))).equal('[redacted:login:L1:password]');
    should((await redaction.saved?.version()) ?? '').not.equal('');
  });
});

it('reads an unversioned store on load but a versioned fallback names an unchanged snapshot without another read', async () => {
  const documents = new MemorySecretDocuments();
  let version = 0;
  let reads = 0;
  const store = {
    read: async () => {
      reads++;
      return await documents.read();
    },
    write: async (document: Parameters<typeof documents.write>[0]) => {
      await documents.write(document);
      version++;
    },
    version: () => version,
  };
  const vault = new SecretVault(store, new FakeSecretCipher());
  const directory = new SecretDirectory(store, new FakeSecretCipher(), CLOCK);
  const empty = await vault.savedVersion();
  const before = reads;
  should(await vault.savedVersion()).equal(empty);
  should(reads).equal(before);
  await directory.put('ALPHA', SAVED);
  should(await vault.savedVersion()).not.equal(empty);
});
