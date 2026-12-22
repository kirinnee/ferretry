import { describe, expect, test } from 'bun:test';
import { inspectBinaryPatch } from '../../daemon/lib/binary-patch.ts';

import { NEW, OLD, patchOf } from '../support/binary-patch.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);
const REFUSED = 'the binary patch could not be inspected safely';

/** Delta instructions that copy 6 bytes of the base, then insert 5: `hello world` → `hello there`. */
const DELTA = new Uint8Array([11, 11, 0x90, 6, 5, ...bytes('there')]);

describe('the binary patch scanner reads both directions of each patch', () => {
  test('a delta and a literal are each decoded and handed to the check, with the path they belong to', async () => {
    const seen: string[] = [];
    await inspectBinaryPatch(
      patchOf([
        ['delta', DELTA],
        ['literal', bytes('hello world')],
      ]),
      async oid => (oid === OLD ? bytes('hello world') : new Uint8Array()),
      (path, data) => {
        seen.push(`${path}:${text(data)}`);
      },
    );
    expect(seen).toEqual(['asset.bin:hello there', 'asset.bin:hello world']);
  });

  test('a new file has no base to read, and a quoted name is read only when both quotes agree', async () => {
    const seen: string[] = [];
    await inspectBinaryPatch(
      patchOf(
        [
          ['literal', bytes('abc')],
          ['literal', bytes('')],
        ],
        { old: '0'.repeat(40), header: 'diff --git "a/sp ace.bin" "b/sp ace.bin"' },
      ),
      async () => {
        throw new Error('a new file has no base blob');
      },
      path => {
        seen.push(path);
      },
    );
    expect(seen).toEqual(['sp ace.bin', 'sp ace.bin']);
  });

  test('a diff with no binary patch passes without reading anything', async () => {
    await inspectBinaryPatch(
      bytes('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n'),
      async () => {
        throw new Error('nothing to read');
      },
      () => {
        throw new Error('nothing to check');
      },
    );
  });

  for (const [label, delta] of [
    ['an unterminated variable-length integer', [128, 128, 128, 128, 128]],
    ['an incomplete decoded file', [11, 1]],
    ['a base of the wrong length', [3, 0]],
    ['a copy past the end of the base', [11, 5, 0x91, 20, 5]],
    ['an insert past the end of the delta', [11, 5, 9, 1]],
    ['an instruction that is zero', [11, 5, 0]],
  ] as const)
    test(`it fails closed for ${label}`, async () => {
      let inspected = false;
      await expect(
        inspectBinaryPatch(
          patchOf([
            ['delta', new Uint8Array(delta)],
            ['literal', bytes('x')],
          ]),
          async () => bytes('hello world'),
          () => {
            inspected = true;
          },
        ),
      ).rejects.toThrow(REFUSED);
      expect(inspected).toBe(false);
    });

  test('it refuses mismatched quoted paths rather than attributing content to another file', async () => {
    await expect(
      inspectBinaryPatch(
        patchOf([['delta', new Uint8Array([0, 1])]], { header: 'diff --git "a/source.bin" "b/other.bin"' }),
        async () => new Uint8Array(),
        () => {},
      ),
    ).rejects.toThrow(REFUSED);
    await expect(
      inspectBinaryPatch(
        patchOf([['delta', new Uint8Array([0, 1])]], { header: 'diff --git a/one.bin b/two.bin' }),
        async () => new Uint8Array(),
        () => {},
      ),
    ).rejects.toThrow(REFUSED);
  });

  test('it refuses a patch with one direction, three directions, no index, a bad part or damaged transport', async () => {
    const one = patchOf([['literal', bytes('a')]]);
    const three = patchOf([
      ['literal', bytes('a')],
      ['literal', bytes('b')],
      ['literal', bytes('c')],
    ]);
    const noIndex = bytes('diff --git a/asset.bin b/asset.bin\nGIT binary patch\nliteral 1\nA\n\n');
    const badPart = bytes(
      `diff --git a/asset.bin b/asset.bin\nindex ${OLD}..${NEW}\nGIT binary patch\nsnippet 1\nA\n\n`,
    );
    const damaged = bytes(
      text(
        patchOf([
          ['literal', bytes('hello')],
          ['literal', bytes('x')],
        ]),
      ).replace(/\nliteral 5\n./u, '\nliteral 5\n~'),
    );
    const oversized = bytes(
      `diff --git a/asset.bin b/asset.bin\nindex ${OLD}..${NEW}\nGIT binary patch\nliteral 99999999999\nA\n\n`,
    );
    const wrongSize = patchOf([['literal', bytes('abc')]]).slice();
    for (const patch of [one, three, noIndex, badPart, damaged, oversized, wrongSize])
      await expect(
        inspectBinaryPatch(
          patch,
          async () => bytes('hello world'),
          () => {},
        ),
      ).rejects.toThrow(REFUSED);
    // A transport line whose declared length does not match its characters, and a size that does not match what was inflated.
    const lies = bytes(
      text(
        patchOf([
          ['literal', bytes('hello')],
          ['literal', bytes('x')],
        ]),
      ).replace('literal 5', 'literal 6'),
    );
    await expect(
      inspectBinaryPatch(
        lies,
        async () => bytes(''),
        () => {},
      ),
    ).rejects.toThrow(REFUSED);
  });

  test('a base blob larger than the move can inspect is refused', async () => {
    await expect(
      inspectBinaryPatch(
        patchOf([
          ['literal', bytes('a')],
          ['literal', bytes('b')],
        ]),
        async () => ({ length: 64 * 1024 * 1024 + 1 }) as Uint8Array,
        () => {},
      ),
    ).rejects.toThrow(REFUSED);
  });
});
