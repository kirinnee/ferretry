import { generateHeapSnapshot } from 'bun';
import { describe, expect, it } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import type { SecretName } from '../../../../contract/index.ts';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { FakeSecretCipher, MemorySecretDocuments } from '../../../unit/daemon/support.ts';

/**
 * CORE-4: the HEAP-SNAPSHOT tests. A snapshot of a test process is large (30-40 s on CI, where the whole quick set shares
 * one process), so they live in the perf tier, not the unit tier. They prove that no live object holds a vault value
 * after the matcher is built, and that the check itself can see a retained copy.
 */
const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;

const rig = (documents: MemorySecretDocuments) => {
  const cipher = new FakeSecretCipher();
  return {
    directory: new SecretDirectory(documents, cipher, CLOCK),
    vault: new SecretVault(documents, cipher),
  };
};

describe('the vault matcher', () => {
  it('holds no plaintext: a heap snapshot taken after the build does not contain the secret', async () => {
    // The secret is only ever a seed in this test's own frame: it is spelled in a helper that returns nothing, and the
    // search needle is spelled after the snapshot, so neither is in the heap the snapshot describes.
    const seed = crypto.randomUUID();
    const spell = (): string => ['hd', seed, 'zq'].join('-');
    // Collected over several turns of the event loop, so garbage from the build is gone before the snapshot is read.
    const heapHolds = async (): Promise<boolean> => {
      for (let turn = 0; turn < 3; turn++) {
        Bun.gc(true);
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      const snapshot = generateHeapSnapshot('v8');
      const text = String(typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot));
      return text.includes(spell());
    };
    const documents = new MemorySecretDocuments();
    const { directory, vault } = rig(documents);
    const redactor = new SecretRedactor(vault);
    const build = async (): Promise<void> => {
      await directory.put('HEAP' as SecretName, spell());
      expect(await redactor.redact(`seen ${spell()}`)).toBe('seen [redacted:HEAP]');
      await new VaultRedaction(vault).read(scope => scope.holdsEncodedValue?.(Buffer.from(spell()), 8));
    };
    await build();
    expect(await heapHolds()).toBe(false);
    // The check can see a retained copy: holding one makes the snapshot contain it.
    const retained = [(await vault.values()).get('HEAP' as SecretName)];
    expect(await heapHolds()).toBe(true);
    expect(retained[0]?.length).toBe(spell().length);
    // A snapshot of a whole unit-test process is large; this is a long test by nature, on a loaded runner more so.
  }, 120_000);
});

describe('no regular expression keeps a value after the build (RegExp.input)', () => {
  // A heap snapshot of the whole test process; collected over several turns so garbage from the build is gone first.
  const snapshotText = async (): Promise<string> => {
    for (let turn = 0; turn < 3; turn++) {
      Bun.gc(true);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const snapshot = generateHeapSnapshot('v8');
    return String(typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot));
  };
  const seed = crypto.randomUUID();
  // The snapshot is JSON, so a needle is ONE line of a value (a newline would be escaped there). Each is spelled in a helper
  // and searched for only after the snapshot, so the test frame holds neither value nor needle.
  const pemMark = (): string => `pem-${seed}-zq`;
  const wideMark = (): string => `wide-${seed}-zq`;
  const pem = (): string =>
    ['-----BEGIN PRIVATE KEY-----', pemMark(), `line-two-${seed}`, '-----END PRIVATE KEY-----', ''].join('\n');
  const wide = (): string => ['ключ', wideMark(), '🔐', 'ключ'].join('-');

  it('a multi-line (PEM-shaped) value and a non-ASCII value are absent from the heap right after the build', async () => {
    const build = async (): Promise<void> => {
      await KeyedMatcher.build(
        new Map([
          ['PEM', pem()],
          ['WIDE', wide()],
        ]),
      );
    };
    await build();
    // No other regular expression ran between the build and the snapshot.
    const heap = await snapshotText();
    expect(heap.includes(pemMark())).toBe(false);
    expect(heap.includes(wideMark())).toBe(false);
  }, 120_000);

  it('the check can see the leak it guards against: a successful regex on a value pins it until the build resets it', async () => {
    const leak = (): void => {
      /\n/u.test(pem());
    };
    // The regex and the snapshot run in ONE synchronous step: any await between them would let other work in this process
    // (a timed-out test still running, a timer) run its own regex and replace RegExp.input, which made this flaky on CI.
    // Turns of the event loop first, so earlier garbage is gone.
    await snapshotText();
    leak();
    Bun.gc(true);
    const snapshot = generateHeapSnapshot('v8');
    expect(String(typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot)).includes(pemMark())).toBe(true);
    /(?:)/u.exec('');
    expect((await snapshotText()).includes(pemMark())).toBe(false);
  }, 120_000);
});
