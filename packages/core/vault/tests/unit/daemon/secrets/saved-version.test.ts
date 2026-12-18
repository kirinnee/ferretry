import { describe, it } from 'bun:test';
import should from 'should';
import {
  FileSecretDocumentStore,
  parseVaultDocument,
} from '../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import type { SealedFiles } from '../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { EphemeralAwareRedactor } from '../../../../daemon/lib/inputs/ephemeral-redactor.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { combinedValues, SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';
import { savedRedaction } from '../../../../daemon/lib/secrets/saved-redaction.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import type { Clock } from '@ferretry/kernel/contract';
import { FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const SAVED = 'saved-secret-value-0123456789';
const TYPED = 'typed-value-for-a-ferret-9876';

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

/** The vault as the daemon composes it: a file store over `files`, the directory that writes it, and the redaction an index is handed. */
const daemonOver = (files: SealedFiles, held: EphemeralValues) => {
  const store = new FileSecretDocumentStore(files);
  const cipher = new FakeSecretCipher();
  const vault = new SecretVault(store, cipher);
  const directory = new SecretDirectory(store, cipher, CLOCK);
  const redaction = new VaultRedaction(
    combinedValues(vault),
    scrub => new EphemeralAwareRedactor(new SecretRedactor(combinedValues(vault)), held).scope(scrub),
    savedRedaction(vault),
  );
  return { store, vault, directory, redaction };
};

describe('the durable version of the saved secrets', () => {
  it('should be empty before anything is saved, then a token that moves on EVERY write', async () => {
    const files = homeOf();
    const { store, directory } = daemonOver(files, new EphemeralValues({ now: () => 1 }));
    should(await store.revision()).equal('empty');
    await directory.put('ALPHA', SAVED);
    const first = await store.revision();
    should(first).not.equal('empty');
    await directory.put('BETA', 'another-secret-value-4567');
    const second = await store.revision();
    should(second).not.equal(first);
    should(await directory.remove('BETA')).equal(true);
    should(await store.revision()).not.equal(second);
  });

  it('should be the same after a restart of the daemon: it is read from the document, never drawn per process', async () => {
    const files = homeOf();
    const held = new EphemeralValues({ now: () => 1 });
    const before = daemonOver(files, held);
    await before.directory.put('ALPHA', SAVED);
    const named = await before.vault.savedVersion();
    const after = daemonOver(files, held);
    should(await after.vault.savedVersion()).equal(named);
    should(await after.redaction.saved?.version()).equal(named);
    // And it is a counter-like token in the file, never a digest of the value.
    should(files.text.get('vault') ?? '').not.containEql(SAVED);
    should(JSON.parse(files.text.get('vault') ?? '{}').revision).equal(named);
  });

  it('should leave the version unknown while a write is in flight and a write that fails, so the next read asks the file', async () => {
    const files = homeOf();
    const { store, directory } = daemonOver(files, new EphemeralValues({ now: () => 1 }));
    await directory.put('ALPHA', SAVED);
    const settled = await store.revision();
    const write = files.writeText;
    files.writeText = async () => {
      throw new Error('disk full');
    };
    await should(directory.put('BETA', 'another-secret-value-4567')).be.rejected();
    files.writeText = write;
    should(await store.revision()).equal(settled);
  });

  it('should name a document written before it had a revision as unnumbered, and read the token back from one that has it', () => {
    const base = { format: 1, cipher: 'FAKE-REVERSED', entries: {} };
    should(parseVaultDocument(JSON.stringify(base)).revision).be.undefined();
    should(parseVaultDocument(JSON.stringify({ ...base, revision: 'r1' })).revision).equal('r1');
    should(parseVaultDocument(JSON.stringify({ ...base, revision: 7 })).revision).be.undefined();
  });

  it('should answer unnumbered for a document with no revision', async () => {
    const files = homeOf();
    files.text.set('vault', JSON.stringify({ format: 1, cipher: 'FAKE-REVERSED', entries: {} }));
    should(await new FileSecretDocumentStore(files).revision()).equal('unnumbered');
  });

  it('should name a store with no revision by what it holds: the same while nothing is saved, another once something is', async () => {
    const documents = new MemorySecretDocuments();
    const vault = new SecretVault(documents, new FakeSecretCipher());
    const directory = new SecretDirectory(documents, new FakeSecretCipher(), CLOCK);
    const none = await vault.savedVersion();
    should(await vault.savedVersion()).equal(none);
    await directory.put('ALPHA', SAVED);
    const one = await vault.savedVersion();
    should(one).not.equal(none);
    should(one).not.containEql(SAVED);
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

  it('should mask the saved secrets in the index view and the live scope, and a typed value only in the live scope', async () => {
    const held = new EphemeralValues({ now: () => 1 });
    const { directory, redaction } = daemonOver(homeOf(), held);
    await directory.put('ALPHA', SAVED);
    held.hold('some-session', TYPED, 'A7', 600);
    const text = `saved ${SAVED} typed ${TYPED} end`;
    const indexed = await redaction.saved?.read(scope => scope.text(text));
    const live = await redaction.read(scope => scope.text(text));
    should(indexed).not.containEql(SAVED);
    should(indexed).containEql(TYPED);
    should(live).not.containEql(SAVED);
    should(live).not.containEql(TYPED);
  });

  it('should fail closed when the store cannot be read', async () => {
    const bad = savedRedaction({
      values: async () => new Map<string, string>(),
      savedVersion: async () => {
        throw new Error('vault.json is damaged');
      },
    });
    await should(bad.version()).be.rejectedWith('vault.json is damaged');
  });
});
