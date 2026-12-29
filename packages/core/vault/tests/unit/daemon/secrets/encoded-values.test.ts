import { expect, test } from 'bun:test';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';

test('encoded file verdict includes typed values, both alignments, newline variants, and revokes with the scope', async () => {
  const values = new EphemeralValues({ now: () => 1000 });
  const credential = 'fixture-é-🔐-credential-431432';
  values.hold('synthetic', credential, 'fixture', 600);
  values.hold('synthetic', 'y', 'short', 600);
  const redaction = new VaultRedaction({ values: async () => new Map() }, scrub => values.compose(scrub));
  let escaped: (() => Promise<boolean> | undefined) | undefined;
  await redaction.read(async scope => {
    escaped = () => scope.holdsEncodedValue?.(Buffer.from('innocent'));
    expect(await scope.holdsEncodedValue?.(Buffer.from('y'), 8)).toBe(false);
    expect(await scope.holdsEncodedValue?.(Buffer.from('y'))).toBe(true);
    for (const encoding of ['utf8', 'utf16le', 'utf16be']) {
      const bytes = Buffer.from(credential, encoding === 'utf8' ? 'utf8' : 'utf16le');
      if (encoding === 'utf16be') bytes.swap16();
      for (const offset of [0, 1]) {
        const mixed = Buffer.concat([Buffer.alloc(offset, 0xff), bytes, Buffer.from([0xfe])]);
        expect(await scope.holdsEncodedValue?.(mixed, 8)).toBe(true);
        expect(await scope.holdsEncodedValue?.(mixed, 8, true)).toBe(encoding !== 'utf8');
      }
    }
  });
  await expect(escaped?.() as Promise<unknown>).rejects.toThrow();
});

test('a multiline prefix without a line break is not the registered credential', async () => {
  const redaction = new VaultRedaction({
    values: async () => new Map([['FIXTURE', 'fixture-first\nfixture-second']]),
  });
  expect(await redaction.read(scope => scope.holdsEncodedValue?.(Buffer.from('fixture-first!fixture-second'), 8))).toBe(
    false,
  );
});

test('encoded file verdict preserves latin1, mixed line endings, trailing CR at EOF, and malformed replacement coverage', async () => {
  for (const value of [
    'fixture-é-credential',
    'fixture-first\nfixture-second\nfixture-third',
    'fixture-eof\r',
    'fixture-\uFFFD-credential',
    'fixture-\uFFFD-credential\r',
  ]) {
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', value]]) });
    const content = value.includes('\uFFFD')
      ? Buffer.concat([Buffer.from('fixture-'), Buffer.from([0xff]), Buffer.from('-credential')])
      : Buffer.from(value.replace('\n', '\r\n').replace(/\r$/, ''), 'latin1');
    expect(await redaction.read(scope => scope.holdsEncodedValue?.(content, 8))).toBe(true);
  }
});

test('encoded file verdict keeps CR-only matches and CRLF values found by the normalized LF look', async () => {
  for (const [value, text] of [
    ['\r', 'prefix\rsuffix'],
    ['fixture-first\r\nfixture-second', 'fixture-first\r\r\nfixture-second'],
  ] as const) {
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', value]]) });
    for (const bigEndian of [false, true]) {
      const bytes = Buffer.from(text, 'utf16le');
      if (bigEndian) bytes.swap16();
      expect(await redaction.read(scope => scope.holdsEncodedValue?.(bytes))).toBe(true);
    }
  }
});

test('leading and trailing empty parts preserve mixed LF/CRLF matches in every encoding and alignment', async () => {
  for (const [value, text] of [
    ['\nfixture-first\nfixture-last', '\r\nfixture-first\r\nfixture-last'],
    ['\r\nfixture-first\nfixture-last', '\r\r\nfixture-first\r\nfixture-last'],
    ['\n\nfixture-last', '\r\n\nfixture-last'],
    ['fixture-first\n', 'fixture-first'],
    ['fixture-first\r\n', 'fixture-first'],
    ['\n'.repeat(8), '\r\n'.repeat(8)],
    ['\r\n'.repeat(4), '\n'.repeat(4)],
  ] as const) {
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', value]]) });
    for (const encoding of ['utf8', 'latin1', 'utf16le', 'utf16be'] as const) {
      const encoded = Buffer.from(text, encoding === 'utf16be' ? 'utf16le' : encoding);
      if (encoding === 'utf16be') encoded.swap16();
      for (const offset of [0, 1]) {
        const bytes = Buffer.concat([Buffer.alloc(offset, 0xff), encoded]);
        expect(await redaction.read(scope => scope.holdsEncodedValue?.(bytes, 8))).toBe(true);
      }
    }
  }
});

test('empty values and empty split parts never turn an absent credential into a match', async () => {
  for (const value of ['', '\n', '\r\n', '\n\n', '\r\n\r\n', '\nfixture-first\nfixture-last']) {
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', value]]) });
    for (const text of ['', 'innocent', '\rfixture-first!fixture-last']) {
      expect(await redaction.read(scope => scope.holdsEncodedValue?.(Buffer.from(text)))).toBe(false);
    }
  }
});

test('each kind of line break in a stored value is found in a file', async () => {
  const cases: readonly (readonly [string, string, boolean])[] = [
    // value, file, found
    ['fixture-first\nfixture-second', 'xx fixture-first\r\nfixture-second yy', true],
    ['fixture-first\r\nfixture-second', 'xx fixture-first\nfixture-second yy', true],
    ['fixture-first\r\nfixture-second', 'xx fixture-first\r\r\nfixture-second yy', true],
    ['fixture-first\nfixture-second\n', 'fixture-first\nfixture-second', true],
    ['fixture-first\nfixture-second\r\n', 'fixture-first\nfixture-second', true],
    ['fixture-first\nfixture-second\r', 'fixture-first\nfixture-second', true],
    ['fixture-first\nfixture-second\r', 'fixture-first\nfixture-second\r', true],
    ['fixture-first\nfixture-second', 'fixture-first fixture-second', false],
    ['fixture-first\nfixture-second\r', 'fixture-first\nfixture-seco', false],
  ];
  for (const [value, file, found] of cases) {
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', value]]) });
    for (const bigEndian of [false, true]) {
      const bytes = Buffer.from(file, 'utf16le');
      if (bigEndian) bytes.swap16();
      expect(await redaction.read(scope => scope.holdsEncodedValue?.(bytes, 8)), JSON.stringify([value, file])).toBe(
        found,
      );
    }
    const utf8 = Buffer.from(file, 'utf8');
    expect(await redaction.read(scope => scope.holdsEncodedValue?.(utf8, 8)), JSON.stringify([value, file])).toBe(
      found,
    );
  }
  // The last input of a regular expression is not the value.
  /(?:)/u.exec('');
  const redaction = new VaultRedaction({
    values: async () => new Map([['FIXTURE', 'fixture-first\r\nfixture-second\r\n']]),
  });
  await redaction.read(scope => scope.holdsEncodedValue?.(Buffer.from('fixture-first\nfixture-second'), 8));
  expect(RegExp.input.includes('fixture-first')).toBe(false);
});
