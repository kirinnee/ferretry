import { expect, test } from 'bun:test';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';

test('encoded file verdict includes typed values, both alignments, newline variants, and revokes with the scope', async () => {
  const values = new EphemeralValues({ now: () => 1000 });
  const credential = 'fixture-é-🔐-credential-431432';
  values.hold('synthetic', credential, 'fixture', 600);
  values.hold('synthetic', 'y', 'short', 600);
  const redaction = new VaultRedaction({ values: async () => new Map() }, scrub => values.compose(scrub));
  let escaped: (() => boolean | undefined) | undefined;
  await redaction.read(scope => {
    escaped = () => scope.holdsEncodedValue?.(Buffer.from('innocent'));
    expect(scope.holdsEncodedValue?.(Buffer.from('y'), 8)).toBe(false);
    expect(scope.holdsEncodedValue?.(Buffer.from('y'))).toBe(true);
    for (const encoding of ['utf8', 'utf16le', 'utf16be']) {
      const bytes = Buffer.from(credential, encoding === 'utf8' ? 'utf8' : 'utf16le');
      if (encoding === 'utf16be') bytes.swap16();
      for (const offset of [0, 1]) {
        const mixed = Buffer.concat([Buffer.alloc(offset, 0xff), bytes, Buffer.from([0xfe])]);
        expect(scope.holdsEncodedValue?.(mixed, 8)).toBe(true);
        expect(scope.holdsEncodedValue?.(mixed, 8, true)).toBe(encoding !== 'utf8');
      }
    }
  });
  expect(escaped).toThrow();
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
