import { describe, expect, test } from 'bun:test';
import type { TranslatorOutput } from '../../../../contract/index.ts';
import { BROKEN_ID_PREFIX, wellFormedId, wellFormedOutput } from '../../../../daemon/lib/tail/record-id.ts';

const SAMPLES = [
  '',
  'plain',
  'uuid-0000-1111',
  'id-\ud800',
  'id-\udc00',
  '\udbff\ud800-x',
  'a\udc00\ud800b',
  '\ud800\ud800',
  '\u{1f332}\ud800',
  '\udc00\u{1f332}',
  'astral-\u{1f332}-\u{10ffff}',
  '\ufffd',
];

describe('the id boundary', () => {
  test('a well-formed id is returned byte for byte', () => {
    for (const id of SAMPLES.filter(sample => sample.isWellFormed())) expect(wellFormedId(id)).toBe(id);
  });

  test('every id comes out well formed, and different ids stay different', () => {
    const out = SAMPLES.map(wellFormedId);
    for (const id of out) expect(id.isWellFormed()).toBe(true);
    expect(new Set(out).size).toBe(SAMPLES.length);
    for (const id of SAMPLES.filter(sample => !sample.isWellFormed()))
      expect(wellFormedId(id).startsWith(BROKEN_ID_PREFIX)).toBe(true);
  });

  test('a broken id and the same id with U+FFFD stay two ids (SQLite would make them one)', () => {
    expect(wellFormedId('k\ud800')).not.toBe(wellFormedId('k\ufffd'));
  });

  test('records, proofs and the record a gap stands in for use ONE mapping; a clean output is the same object', () => {
    const base = { registers: [], cursor: '', consumed: 0 };
    const clean: TranslatorOutput = {
      ...base,
      records: [{ recordId: 'a', kind: 'user' }],
      proofs: [{ key: 'k', recordId: 'a', via: 'transcript' }],
      gaps: [{ reason: 'reconnect', filledBy: 'a' }],
    };
    expect(wellFormedOutput(clean)).toBe(clean);
    const out = wellFormedOutput({
      ...base,
      records: [{ recordId: 'x\ud800', kind: 'user' }],
      proofs: [{ key: 'k\ud800', recordId: 'x\ud800', via: 'transcript' }],
      gaps: [{ reason: 'reconnect', filledBy: 'x\ud800' }, { reason: 'too-large' }],
    });
    const mapped = wellFormedId('x\ud800');
    expect(out.records[0]?.recordId).toBe(mapped);
    expect(out.proofs[0]).toEqual({ key: 'k\ud800', recordId: mapped, via: 'transcript' });
    expect(out.gaps).toEqual([{ reason: 'reconnect', filledBy: mapped }, { reason: 'too-large' }]);
  });
});
