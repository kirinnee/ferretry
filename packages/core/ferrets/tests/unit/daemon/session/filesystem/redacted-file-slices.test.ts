import { describe, expect, it } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { unnamedSecretRanges } from '@ferretry/std/credential-words';
import { fileHoldsValue, redactedFile } from '../../../../../daemon/lib/session/filesystem/redacted-file.ts';

/**
 * CORE-4b: the unnamed-secret rule is read in stretches of at most 128 KiB, each ending where no run of its alphabet can
 * cross, so a token at the edge of a stretch is still seen whole. The answer must be the whole text's, whatever the
 * offset: the masked text is compared with the rule applied to the text in one piece.
 */
const SCAN = 128 * 1024;
const TOKEN = '0123456789abcdefABCDEF9876543210azQWERTYuiopASDFGHjklZXCVBNm';

const starredWhere = (text: string): string => {
  const out = text.split('');
  for (const { start, end } of unnamedSecretRanges(text)) for (let at = start; at < end; at++) out[at] = '*';
  return out.join('');
};

describe('the unnamed-secret scan in stretches gives the whole text answer at every edge', () => {
  const ranging = async (text: string): Promise<string> =>
    (await new FakeRedaction(new Map()).read(async scope => await redactedFile(text, scope))).text;

  for (const [name, before, after] of [
    ['a token between spaces', ' ', ' '],
    ['a token in a run of its own alphabet', 'A'.repeat(20), 'B'.repeat(20)],
    ['a padded token', ' ', '=='],
    ['a token ending in a line break', '\n', '\r\n'],
  ] as const)
    it(`${name}, starting k units before the stretch edge, for k across the token`, async () => {
      for (let k = 0; k <= TOKEN.length + 2; k += 3) {
        const head = ' '.repeat(SCAN - k - before.length) + before;
        const text = `${head}${TOKEN}${after}${' tail'.repeat(40)}`;
        const masked = await ranging(text);
        expect(masked).toBe(starredWhere(text));
        expect(masked.includes(TOKEN.slice(0, 20))).toBe(false);
      }
    }, 60_000);

  it('a token past the first stretch is held (fileHoldsValue), at the edge too', async () => {
    for (const k of [0, 1, 31, 32, 33, 60]) {
      const bytes = Buffer.from(`${' '.repeat(SCAN - k)}${TOKEN}${' '.repeat(10)}`);
      expect(await new FakeRedaction(new Map()).read(async scope => await fileHoldsValue(bytes, scope))).toBe(true);
    }
    const none = Buffer.from(`${' '.repeat(SCAN + 100)}plain words only`);
    expect(await new FakeRedaction(new Map()).read(async scope => await fileHoldsValue(none, scope))).toBe(false);
  });
});
