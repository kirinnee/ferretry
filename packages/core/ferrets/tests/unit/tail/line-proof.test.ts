import { expect, test } from 'bun:test';
import { PROOF_BYTES, lineProof, matchesProof } from '../../../daemon/lib/tail/line-proof.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test('the proof is the last complete line, a lone newline included, and nothing for no bytes', () => {
  expect(lineProof(bytes(''))).toBeUndefined();
  expect(lineProof(bytes('\n'))?.length).toBe(1);
  expect(lineProof(bytes('a\nbc\n'))?.length).toBe(3);
  expect(lineProof(bytes('a\n\n'))?.length).toBe(1);
  expect(lineProof(bytes('a\nopen'))?.length).toBe(6);
});

test('a long line is held to its last PROOF_BYTES', () => {
  expect(lineProof(bytes(`${'x'.repeat(PROOF_BYTES * 2)}\n`))?.length).toBe(PROOF_BYTES);
});

test('a read matches only when it is exactly those bytes', () => {
  const proof = lineProof(bytes('one\ntwo\n'));
  if (proof === undefined) throw new Error('a proof is made');
  expect(matchesProof(bytes('two\n'), proof)).toBe(true);
  expect(matchesProof(bytes('tw0\n'), proof)).toBe(false);
  expect(matchesProof(bytes('wo\n'), proof)).toBe(false);
  expect(matchesProof(bytes('two\nx'), proof)).toBe(false);
});
