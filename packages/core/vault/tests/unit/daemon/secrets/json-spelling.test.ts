import { describe, expect, spyOn, test } from 'bun:test';
import { MAX_SECRET_VALUE_LENGTH, type SecretName } from '../../../../contract/index.ts';
import { jsonSpelling } from '../../../../daemon/lib/secrets/json-spelling.ts';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';

/** A key file as people store one: many lines, a break at the end. Made up. */
const KEY = `-----BEGIN FIXTURE-----\n${Array.from({ length: 24 }, (_, at) => `line-${at}-abcdefghijklmnopqrstuvwxyz0123456789`).join('\n')}\n-----END FIXTURE-----\n`;
const QUOTED = 'pass "word" in C:\\folder-0123';
const values = new Map([
  ['KEY', KEY],
  ['QUOTED', QUOTED],
  ['PLAIN', 'plain-value-0123456789'],
]);
const inside = (value: string): string => JSON.stringify({ kind: 'account', field: value, after: 'seen' }, null, 2);
const crlf = (text: string): string => text.replaceAll('\n', '\r\n');

/** The same values, held by the vault, and held for one read only (a typed input, a saved login). */
const redactions: readonly [string, () => VaultRedaction][] = [
  [
    'the vault',
    () =>
      new VaultRedaction({
        open: async () => ({ transient: new Map(), matchers: [await KeyedMatcher.build(values)] }),
      } as never),
  ],
  ['one read', () => new VaultRedaction({ values: async () => values as ReadonlyMap<SecretName, string> })],
];

test('how JSON writes a value, and nothing for one it writes as it is', () => {
  for (const same of ['', 'plain-value', 'ключ-🔐-é/']) expect(jsonSpelling(same)).toBeUndefined();
  for (const other of [QUOTED, KEY, 'tab\there', 'half \ud800 of one'])
    expect(jsonSpelling(other)).toBe(JSON.stringify(other).slice(1, -1));
  const most = `${'x'.repeat(MAX_SECRET_VALUE_LENGTH - 2)}\n`;
  expect(jsonSpelling(most)).toHaveLength(MAX_SECRET_VALUE_LENGTH);
  expect(jsonSpelling(`x${most}`)).toBeUndefined();
});

for (const [held, make] of redactions)
  describe(`a value inside JSON, held by ${held}`, () => {
    test('is named in a text, whichever line breaks and whether or not the last one is there', async () => {
      await make().read(async scope => {
        for (const field of [KEY, KEY.slice(0, -1), `before ${KEY} after`, QUOTED]) {
          for (const text of [scope.text(inside(field)), await scope.textAsync?.(inside(field))]) {
            const shown = JSON.parse(text ?? '') as { field: string; after: string };
            expect(shown.field).toContain('[redacted:');
            expect(shown.field).not.toContain('abcdefghijklmnop');
            expect(shown.field).not.toContain('folder');
            expect(shown.after).toBe('seen');
          }
        }
        expect(scope.text('nothing of it "here"\\n')).toBe('nothing of it "here"\\n');
      });
    });

    test('is found in a file, in every encoding', async () => {
      await make().read(async scope => {
        for (const field of [KEY, KEY.slice(0, -1), crlf(KEY), crlf(KEY).slice(0, -2), QUOTED]) {
          const wide = Buffer.from(inside(field), 'utf16le');
          for (const bytes of [Buffer.from(inside(field)), wide, Buffer.from(wide).swap16()])
            expect(await scope.holdsEncodedValue?.(bytes, 8)).toBe(true);
          expect(await scope.secretNamesIn?.(Buffer.from(inside(field)))).toEqual([
            field === QUOTED ? 'QUOTED' : 'KEY',
          ]);
        }
        expect(await scope.secretNamesIn?.(Buffer.from('nothing of it'))).toEqual([]);
        expect(await scope.holdsEncodedValue?.(Buffer.from(inside(KEY.replace('line-3', 'line-X'))), 8)).toBe(false);
      });
    });

    test('is held back from a text that ends in the middle of it', async () => {
      await make().read(scope => {
        const text = inside(KEY);
        const at = text.indexOf('-----BEGIN');
        for (let end = at + 12; end < at + 900; end += 37)
          expect(scope.heldBack?.(text.slice(0, end))).toBeGreaterThanOrEqual(end - at);
      });
    });
  });

test('a key of many lines is named where a text prints it without its last line break', async () => {
  for (const [, make] of redactions)
    await make().read(async scope => {
      for (const text of [scope.text(`$ cat key\n${KEY.slice(0, -1)}`), await scope.textAsync?.(KEY.slice(0, -1))]) {
        expect(text).toEndWith('[redacted:KEY]');
        expect(text).not.toContain('FIXTURE');
      }
    });
});

test('many keys that begin alike: each is named, and a text full of that beginning is read in a few turns', async () => {
  const first = KEY.slice(0, KEY.indexOf('\n') + 1);
  const many = new Map(
    Array.from({ length: 41 }, (_, at) => [`KEY_${at}`, KEY.replaceAll('abcdef', String(100_000 + at))] as const),
  );
  const matcher = await KeyedMatcher.build(many);
  for (const [name, key] of [...many].slice(38)) {
    expect(matcher.matches(`${first}${key} after`)).toContainEqual({
      start: first.length,
      end: first.length + key.length,
      name,
    });
    expect(await matcher.namesIn(Buffer.from(JSON.stringify(key)))).toEqual([name]);
    expect(await matcher.namesIn(Buffer.from(key, 'utf16le').swap16())).toEqual([name]);
  }
  // A turn of the event loop is handed back for every two million units of work, hashing included.
  const turns = spyOn(Bun, 'sleep');
  try {
    expect(await matcher.matchesAsync(first.repeat(200))).toEqual([]);
    expect(turns.mock.calls.length).toBeLessThan(20);
  } finally {
    turns.mockRestore();
  }
});

test('a token stored with a line break at its end is named where a text prints it without; a short rest is not', async () => {
  for (const end of ['\n', '\r\n', '\r']) {
    const stored = new Map([
      ['TOKEN', `token-0123456789${end}`],
      ['EIGHT', `8-signs-${end}`],
      ['SHORT', `1234567${end}`],
    ]);
    const vault = await KeyedMatcher.build(stored);
    for (const source of [{ matcher: async () => vault }, { values: async () => stored }])
      await new VaultRedaction(source).read(scope => {
        expect(scope.text('use token-0123456789 and 8-signs- now, not 1234567')).toBe(
          'use [redacted:TOKEN] and [redacted:EIGHT] now, not 1234567',
        );
        expect(scope.text(`with it: 1234567${end}`)).toBe('with it: [redacted:SHORT]');
        expect(scope.heldBack?.(`a long enough text that ends in token-012345678`)).toBe('token-012345678'.length);
      });
  }
});

test('two names of one value are both said, and a value that reads alike in JSON has no second entry', async () => {
  const both = await KeyedMatcher.build(
    new Map([
      ['A', QUOTED],
      ['B', QUOTED],
    ]),
  );
  expect(both.matches(inside(QUOTED)).map(match => match.name)).toEqual(['A', 'B']);
  expect(await both.namesIn(Buffer.from(inside(QUOTED)))).toEqual(['A', 'B']);
});
