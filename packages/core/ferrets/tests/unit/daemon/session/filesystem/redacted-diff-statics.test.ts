import { describe, expect, it } from 'bun:test';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { redactedDiff } from '../../../../../daemon/lib/session/filesystem/redacted-diff.ts';
import {
  fileHoldsValue,
  redactedFile,
  redactedFileBase64,
} from '../../../../../daemon/lib/session/filesystem/redacted-file.ts';

/**
 * CORE-4b: no regular expression touches an unmasked line (a match leaves its input in `RegExp.input`, `lastMatch` and
 * the rest). The statics are read directly: a heap snapshot cannot stand in for it, because the engine keeps its own cache
 * of the last `split` (measured: a bare split of the diff keeps every part reachable past a collection).
 */
const KEY = 'fixture-statics-secret-0007';
const MARK = 'unmasked-line-marker-0042';
const statics = (): string =>
  [
    RegExp.input,
    RegExp.lastMatch,
    RegExp.leftContext,
    RegExp.rightContext,
    RegExp.$1,
    RegExp.$2,
    RegExp.lastParen,
  ].join('\u0000');

describe('a read leaves no unmasked line in a RegExp static', () => {
  it('redactedDiff: CRLF context, a heading and a changed line', async () => {
    const diff = [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      `@@ -1,3 +1,3 @@ heading ${MARK}`,
      ` context ${MARK}\r`,
      `-removed ${MARK}\r`,
      `+added ${MARK} ${KEY}\r`,
      '',
    ].join('\n');
    /(?:)/u.exec('');
    const out = await new FakeRedaction(new Map([['S' as SecretName, KEY]])).read(
      async scope => await redactedDiff(diff, { ...scope, linesAsync: async (l, m) => scope.lines(l, m) }),
    );
    expect(out.covered).toBe(true);
    expect(statics().includes(MARK)).toBe(false);
  });

  it('redactedFile: CRLF lines', async () => {
    const text = `a ${MARK}\r\nb ${KEY}\r\nc ${MARK}\r\n`;
    /(?:)/u.exec('');
    const out = await new FakeRedaction(new Map([['S' as SecretName, KEY]])).read(
      async scope => await redactedFile(text, scope),
    );
    expect(out.covered).toBe(true);
    expect(statics().includes(MARK)).toBe(false);
  });

  // A 40-character high-entropy token is what the unnamed-secret rule matches; its match used to keep the whole text.
  const token = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(30))).toString('base64url');

  it('redactedFile with a token the unnamed-secret rule matches, next to a vault value', async () => {
    const text = `a ${MARK}\nsecret=${token()} ${KEY}\nc ${MARK}\n`;
    /(?:)/u.exec('');
    const out = await new FakeRedaction(new Map([['S' as SecretName, KEY]])).read(
      async scope => await redactedFile(text, scope),
    );
    expect(out.covered).toBe(true);
    expect(statics().includes(MARK)).toBe(false);
    expect(statics().includes(KEY)).toBe(false);
  });

  it('redactedFileBase64 and fileHoldsValue with such a token', async () => {
    const bytes = Buffer.from(`a ${MARK}\nsecret=${token()} ${KEY}\nc ${MARK}\n`);
    /(?:)/u.exec('');
    const vault = new FakeRedaction(new Map([['S' as SecretName, KEY]]));
    await vault.read(async scope => await redactedFileBase64(bytes.toString('base64'), scope));
    expect(statics().includes(KEY)).toBe(false);
    expect(statics().includes(MARK)).toBe(false);
    expect(await vault.read(async scope => await fileHoldsValue(bytes, scope))).toBe(true);
    expect(statics().includes(KEY)).toBe(false);
  });
});
