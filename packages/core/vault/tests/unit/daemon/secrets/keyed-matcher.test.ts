import { describe, expect, it, spyOn } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import type { SecretName } from '../../../../contract/index.ts';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretStoreError, type SecretVaultDocument } from '../../../../daemon/lib/secrets/types.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const TOKEN = 'sk-live-0123456789-abcdef';
const OTHER = 'ghp_zyxwvutsrqponmlkjihgfedcba';

/** The cipher, counting how many times a read of the vault OPENS ciphertext. */
class CountingCipher extends FakeSecretCipher {
  opens = 0;

  override async openAll(
    entries: Readonly<Record<SecretName, { readonly iv: string; readonly ciphertext: string }>>,
  ): Promise<ReadonlyMap<SecretName, string>> {
    this.opens += 1;
    return await super.openAll(entries);
  }
}

/** A store that counts its own writes, as the file store does, so masking costs it no read. */
class TrackedDocuments extends MemorySecretDocuments {
  writes = 0;
  reads = 0;

  override async read(): Promise<SecretVaultDocument | undefined> {
    this.reads += 1;
    return await super.read();
  }

  override async write(document: SecretVaultDocument): Promise<void> {
    this.writes += 1;
    await super.write(document);
    this.writes += 1;
  }

  version(): number {
    return this.writes;
  }
}

const rig = (documents: MemorySecretDocuments) => {
  const cipher = new CountingCipher();
  return {
    cipher,
    directory: new SecretDirectory(documents, cipher, CLOCK),
    vault: new SecretVault(documents, cipher),
  };
};

for (const [shape, make] of [
  ['a tracked store', () => new TrackedDocuments()],
  ['an untracked store', () => new MemorySecretDocuments()],
] as const) {
  describe(`one matcher per vault version over ${shape}`, () => {
    it('1,000 masks open the vault once', async () => {
      const { cipher, directory, vault } = rig(make());
      await directory.put('TOKEN' as SecretName, TOKEN);
      const redactor = new SecretRedactor(vault);
      for (let index = 0; index < 1000; index++)
        expect(await redactor.redact(`row ${index} ${TOKEN}`)).toBe(`row ${index} [redacted:TOKEN]`);
      expect(cipher.opens).toBe(1);
    });

    it('a burst of concurrent masks shares one build', async () => {
      const { cipher, directory, vault } = rig(make());
      await directory.put('TOKEN' as SecretName, TOKEN);
      const redactor = new SecretRedactor(vault);
      const all = await Promise.all(Array.from({ length: 200 }, async () => await redactor.redact(TOKEN)));
      expect(new Set(all)).toEqual(new Set(['[redacted:TOKEN]']));
      expect(cipher.opens).toBe(1);
    });

    it('a rotation, a new secret and a delete are used by the very next mask', async () => {
      const { directory, vault } = rig(make());
      const redactor = new SecretRedactor(vault);
      await directory.put('TOKEN' as SecretName, TOKEN);
      expect(await redactor.redact(`${TOKEN} ${OTHER}`)).toBe(`[redacted:TOKEN] ${OTHER}`);
      await directory.put('TOKEN' as SecretName, OTHER);
      expect(await redactor.redact(`${TOKEN} ${OTHER}`)).toBe(`${TOKEN} [redacted:TOKEN]`);
      await directory.put('SECOND' as SecretName, TOKEN);
      expect(await redactor.redact(`${TOKEN} ${OTHER}`)).toBe(`[redacted:SECOND] [redacted:TOKEN]`);
      await directory.remove('TOKEN' as SecretName);
      expect(await redactor.redact(`${TOKEN} ${OTHER}`)).toBe(`[redacted:SECOND] ${OTHER}`);
    });

    it('a launch still opens the vault on every use', async () => {
      const { cipher, directory, vault } = rig(make());
      await directory.put('TOKEN' as SecretName, TOKEN);
      await vault.values();
      await vault.values();
      await vault.openEntry('TOKEN' as SecretName);
      expect(cipher.opens).toBe(3);
    });
  });
}

describe('a tracked store', () => {
  it('costs masking no read of the document once the matcher is built', async () => {
    const documents = new TrackedDocuments();
    const { directory, vault } = rig(documents);
    await directory.put('TOKEN' as SecretName, TOKEN);
    const redactor = new SecretRedactor(vault);
    await redactor.redact(TOKEN);
    const before = documents.reads;
    for (let index = 0; index < 100; index++) await redactor.redact(TOKEN);
    expect(documents.reads).toBe(before);
  });
});

describe('the vault matcher', () => {
  it('fails closed when the vault cannot be opened, caches nothing, and recovers once it can', async () => {
    const documents = new TrackedDocuments();
    const { directory, vault } = rig(documents);
    await directory.put('TOKEN' as SecretName, TOKEN);
    const read = documents.read.bind(documents);
    documents.read = async () => {
      throw new SecretStoreError('undecipherable', 'wrong key');
    };
    const redactor = new SecretRedactor(vault);
    await expect(redactor.redact('anything')).rejects.toThrow();
    await expect(redactor.redact('anything')).rejects.toThrow();
    documents.read = read;
    expect(await redactor.redact(TOKEN)).toBe('[redacted:TOKEN]');
  });
});

const matcher = await KeyedMatcher.build(
  new Map([
    ['LONG', 'abcdefghijklmnopqrstuvwxyz0123'],
    ['SHORT', 'pin-4321'],
    ['TWIN', 'pin-4321'],
    ['UNI', 'ключ-🔐-secret-value'],
  ]),
);
describe('a cut output blanks its last 11 characters BEFORE any trailing U+FFFD (a split character)', () => {
  const VALUE = 'abcdefghijk€-the-rest-of-the-value';
  const redactor = async (): Promise<SecretRedactor> => {
    const built = await KeyedMatcher.build(new Map([['V', VALUE]]));
    return new SecretRedactor({ matcher: async () => built });
  };

  for (const kept of [10, 11])
    for (const tail of ['\uFFFD', '\uFFFD\uFFFD'])
      it(`a cut after ${kept} characters of a value and ${tail.length} replacement character(s) leaves none of them`, async () => {
        const text = `ZZZZ-${VALUE.slice(0, kept)}${tail}`;
        const out = await (await redactor()).batch(scrub => scrub.text(text, true));
        // The 11 characters before the replacement characters are blanked: 11 of them are the value's prefix (kept = 11),
        // or the value's 10 and the character in front of it (kept = 10). Nothing of the value is left in clear.
        expect(out).toBe(`${text.slice(0, 5 + kept - 11)}…[cut]`);
        expect(out).not.toContain('a');
      });
});

describe('KeyedMatcher', () => {
  it('finds every occurrence, overlaps included, naming each secret and never reading a value', async () => {
    const found = matcher.matches('x pin-4321 y abcdefghijklmnopqrstuvwxyz0123 ключ-🔐-secret-value');
    expect(found.map(({ name }) => name).sort()).toEqual(['LONG', 'SHORT', 'TWIN', 'UNI']);
    expect((await KeyedMatcher.build(new Map([['A', 'aaaaaaaa']]))).matches('aaaaaaaaaa')).toHaveLength(3);
  });

  it('finds nothing in text that is not a value, whatever its hash', async () => {
    expect(matcher.matches('abcdefghijklmnopqrstuvwxyz012x pin-432 pin_4321')).toEqual([]);
    expect(matcher.matches('')).toEqual([]);
    expect((await KeyedMatcher.build(new Map())).matches('anything')).toEqual([]);
  });

  it('skips values shorter than the minimum the caller asks for', () => {
    expect(matcher.matches('pin-4321', 9)).toEqual([]);
    expect(matcher.matches('pin-4321', 8)).toHaveLength(2);
  });

  it('reports a value cut short at the end only from 12 characters of it (shorter prefixes are blanked by the caller)', () => {
    expect(matcher.cut('output pin-43')).toBeUndefined();
    expect(matcher.cut('output abcdefghijkl')?.start).toBe(7);
    expect(matcher.cut('output abcdefghijk')).toBeUndefined();
    expect(matcher.cut('output abcdefghijklmnopqrstuvwxyz012')?.name).toBe('LONG');
    expect(matcher.cut('no prefix here')).toBeUndefined();
    // Trailing replacement characters from a split character do not shield the prefix.
    expect(matcher.cut('output abcdefghijkl�')?.start).toBe(7);
  });

  it('finds a value in bytes in every encoding and both alignments, and only wide ones when asked', async () => {
    const value = 'ключ-🔐-secret-value';
    const wide = Buffer.from(value, 'utf16le');
    const forms = {
      utf8: Buffer.from(value),
      utf16le: wide,
      utf16be: Buffer.from(wide).swap16(),
    };
    for (const [encoding, encoded] of Object.entries(forms))
      for (const offset of [0, 1]) {
        const bytes = Buffer.concat([Buffer.alloc(offset, 0xff), encoded, Buffer.from([0xfe])]);
        expect(await matcher.holds(bytes)).toBe(true);
        expect(await matcher.holds(bytes, 0, true)).toBe(encoding !== 'utf8');
      }
    expect(await matcher.holds(Buffer.from('innocent text with nothing in it'))).toBe(false);
    expect(await matcher.holds(Buffer.from('pin-4321'), 9)).toBe(false);
  });

  it('finds LF and CRLF spellings and a value without its trailing line break', async () => {
    const lines = await KeyedMatcher.build(new Map([['KEY', 'line-one-of-key\nline-two-of-key\n']]));
    expect(await lines.holds(Buffer.from('line-one-of-key\r\nline-two-of-key\r\n'))).toBe(true);
    expect(await lines.holds(Buffer.from('line-one-of-key\nline-two-of-key'))).toBe(true);
    expect(await lines.holds(Buffer.from('line-one-of-key!line-two-of-key'))).toBe(false);
  });

  it('forms a multi-line value stored with CRLF, or with no trailing break, in its other line-break spellings', async () => {
    const crlf = await KeyedMatcher.build(new Map([['CRLF', 'crlf-one-of-key\r\ncrlf-two-of-key\r\n']]));
    expect(await crlf.holds(Buffer.from('crlf-one-of-key\ncrlf-two-of-key\n'))).toBe(true);
    expect(await crlf.holds(Buffer.from('crlf-one-of-key\r\ncrlf-two-of-key'))).toBe(true);
    const bare = await KeyedMatcher.build(new Map([['BARE', 'bare-one-of-key\nbare-two-of-key']]));
    expect(await bare.holds(Buffer.from('bare-one-of-key\r\nbare-two-of-key'))).toBe(true);
    expect(await bare.holds(Buffer.from('bare-one-of-key\nbare-two-of-key\n'))).toBe(true);
  });

  it('names every secret that shares one non-ASCII value, in the UTF-8 bytes of a file', async () => {
    const value = 'ключ-🔐-shared-value';
    const both = await KeyedMatcher.build(
      new Map([
        ['FIRST', value],
        ['SECOND', value],
      ]),
    );
    expect(await both.namesIn(Buffer.from(`before ${value} after`, 'utf8'))).toEqual(['FIRST', 'SECOND']);
  });

  it('hands the event loop a turn while building once it has held the thread for a slice', async () => {
    const real = performance.now.bind(performance);
    let clock = 0;
    // Every read of the clock is 20 ms later than the last, so the build is always past its 16 ms slice.
    performance.now = () => (clock += 20);
    const sleeps = spyOn(Bun, 'sleep');
    try {
      const built = await KeyedMatcher.build(
        new Map([
          ['A', 'yield-test-value-a-0123456789'],
          ['B', 'yield-test-value-b-0123456789'],
          ['C', 'yield-test-value-c-0123456789'],
        ]),
      );
      expect(await built.holds(Buffer.from('xx yield-test-value-c-0123456789 xx'))).toBe(true);
    } finally {
      performance.now = real;
    }
    expect(sleeps).toHaveBeenCalled();
    sleeps.mockRestore();
  });

  it('reads an ASCII, a latin1 and a multi-line value in every spelling, at both byte alignments', async () => {
    const ascii = 'plain-ascii-secret-value';
    const latin = 'café-secret-value-1';
    const lines = 'a\r\nb-line-two-of-the-key\nc-line-three\n';
    const both = await KeyedMatcher.build(
      new Map([
        ['ASCII', ascii],
        ['LATIN', latin],
        ['LINES', lines],
      ]),
    );
    const spelled = (text: string, encoding: 'utf8' | 'latin1' | 'utf16le' | 'utf16be'): Buffer =>
      encoding === 'utf16be' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, encoding);
    const cases: [string, string, 'utf8' | 'latin1' | 'utf16le' | 'utf16be'][] = [
      ['ASCII', ascii, 'utf8'],
      ['ASCII', ascii, 'utf16le'],
      ['ASCII', ascii, 'utf16be'],
      ['LATIN', latin, 'latin1'],
      ['LATIN', latin, 'utf8'],
      ['LATIN', latin, 'utf16be'],
      // A break inside the first 12 characters: the LF-only and no-trailing-break forms have their own anchor.
      ['LINES', 'a\nb-line-two-of-the-key\nc-line-three\n', 'utf16le'],
      ['LINES', 'a\r\nb-line-two-of-the-key\r\nc-line-three', 'utf8'],
      ['LINES', 'a\nb-line-two-of-the-key\nc-line-three', 'utf16be'],
    ];
    for (const [name, text, encoding] of cases)
      for (const offset of [0, 1])
        expect(
          await both.namesIn(Buffer.concat([Buffer.alloc(offset, 0x41), spelled(text, encoding), Buffer.from([0x7e])])),
        ).toContain(name);
    expect(await both.holds(Buffer.from('plain-ascii-secret-valuX'))).toBe(false);
    expect(await both.holds(spelled('plain-ascii-secret-valuX', 'utf16le'))).toBe(false);
  });

  it('names a cut tail by the anchor alone: only a value whose first 12 characters survive is named', async () => {
    const named = await KeyedMatcher.build(new Map([['A', 'abcdefghijkl-first-value-tail']]));
    expect(named.cut('xx abcdefghijkl-first')?.name).toBe('A');
    expect(named.cut('xx abcdefghijkX-first')).toBeUndefined();
    // A value that is already whole in the cut output is the business of `matches`, not of a cut.
    expect(named.cut('xx abcdefghijkl-first-value-tail')).toBeUndefined();
  });

  it('names the secrets spelled in bytes', async () => {
    expect([...(await matcher.namesIn(Buffer.from('a pin-4321 b')))].sort()).toEqual(['SHORT', 'TWIN']);
  });

  it('never lets an empty value match anything', async () => {
    const empty = await KeyedMatcher.build(new Map([['E', '']]));
    expect(empty.matches('anything')).toEqual([]);
    expect(await empty.holds(Buffer.from('anything'))).toBe(false);
  });

  it('keeps the vault matcher fingerprint equal exactly when the set of values is equal', async () => {
    const one = new VaultRedaction(new SecretRedactorSource({ A: TOKEN, B: OTHER }));
    const same = new VaultRedaction(new SecretRedactorSource({ Z: OTHER, Y: TOKEN }));
    const different = new VaultRedaction(new SecretRedactorSource({ A: TOKEN }));
    const print = async (redaction: VaultRedaction): Promise<string | undefined> =>
      await redaction.read(scope => scope.fingerprint?.());
    expect(await print(one)).toBe(await print(same));
    expect(await print(one)).not.toBe(await print(different));
  });
});

describe('the synchronous lines are bounded at 64 KiB; linesAsync takes any size', () => {
  const read = async <T>(
    use: (scope: Parameters<Parameters<VaultRedaction['read']>[0]>[0]) => T | Promise<T>,
  ): Promise<T> => await new VaultRedaction(new SecretRedactorSource({ A: TOKEN, B: OTHER })).read(use);

  it('masks the same text the same way through lines and linesAsync, up to the bound', async () => {
    const lines = [`first ${TOKEN} `, `second ${OTHER.slice(0, 10)}`, `${OTHER.slice(10)} end\n`];
    const sync = await read(scope => scope.lines(lines));
    const slow = await read(async scope => await scope.linesAsync?.(lines));
    expect(slow).toEqual(sync);
    expect(sync.join('')).not.toContain(TOKEN);
    expect(sync.join('')).not.toContain(OTHER);
  });

  it('throws on a text over 64 KiB (a programming error, never a silent pass) and masks it asynchronously', async () => {
    const big = `${'x'.repeat(70 * 1024)}${TOKEN}${'y'.repeat(1000)}`;
    await expect(read(scope => scope.lines([big]))).rejects.toThrow(/too large for the synchronous lines/);
    const out = await read(async scope => await scope.linesAsync?.([big]));
    expect(out?.[0]?.includes(TOKEN)).toBe(false);
    expect(out?.[0]).toBe(`${'x'.repeat(70 * 1024)}${'*'.repeat(TOKEN.length)}${'y'.repeat(1000)}`);
  });

  it('the text of exactly 64 KiB is still accepted', async () => {
    const edge = `${'z'.repeat(64 * 1024 - TOKEN.length)}${TOKEN}`;
    expect(edge.length).toBe(64 * 1024);
    const out = await read(scope => scope.lines([edge]));
    expect(out[0]?.includes(TOKEN)).toBe(false);
  });
});

/** A keyed source over fixed values, to compare fingerprints without a store. */
class SecretRedactorSource {
  constructor(private readonly values: Readonly<Record<string, string>>) {}

  async matcher(): Promise<KeyedMatcher> {
    return await KeyedMatcher.build(new Map(Object.entries(this.values)));
  }
}

describe('a build ends on a fixed text of its own', () => {
  const FIXED = 'a fixed "text"\nwith a second line and é';
  const probes = [
    'see twenty-chars-value-x1 here',
    'abc twenty-chars-va',
    `before ${FIXED} after`,
    FIXED,
    'abc a fixed "text"',
  ];

  it('hands out the same as a build without it, and nothing of that text', async () => {
    for (const values of [new Map<string, string>(), new Map([['ONE', 'twenty-chars-value-x1']])]) {
      const covered = await KeyedMatcher.build(values);
      const bare = await KeyedMatcher.build(values, false);
      expect(covered.valueDigests).toEqual(bare.valueDigests);
      for (const probe of probes) {
        expect(covered.matches(probe), probe).toEqual(bare.matches(probe));
        expect(covered.cut(probe), probe).toEqual(bare.cut(probe));
      }
      // The fixed text is not held back, not masked, and not a part of the fingerprint.
      expect(covered.matches(FIXED)).toEqual([]);
      expect(covered.cut('abc a fixed "text"')).toBeUndefined();
    }
    expect(
      (await KeyedMatcher.build(new Map([['ONE', 'twenty-chars-value-x1']]))).cut('abc twenty-chars-va')?.start,
    ).toBe(4);
  });
});
