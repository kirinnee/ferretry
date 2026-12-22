import { describe, expect, test } from 'bun:test';
import { RECORD_ID_MAX, type TranslatorOutput } from '../../../../contract/index.ts';
import {
  BROKEN_HEX_MAX,
  BROKEN_ID_PREFIX,
  LONG_ID_PREFIX,
  wellFormedId,
  wellFormedOutput,
} from '../../../../daemon/lib/tail/record-id.ts';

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
  `${'x'.repeat(125)}\ud800`,
  `${'x'.repeat(126)}\ud800`,
  `${'x'.repeat(511)}\ud800`,
  `${'y'.repeat(511)}\ud800`,
  'x'.repeat(RECORD_ID_MAX),
  'x'.repeat(RECORD_ID_MAX + 1),
  'x'.repeat(5_000),
  'z'.repeat(5_000),
];

describe('the id boundary', () => {
  test('a well-formed id of at most RECORD_ID_MAX is returned byte for byte', () => {
    for (const id of SAMPLES.filter(sample => sample.isWellFormed() && sample.length <= RECORD_ID_MAX))
      expect(wellFormedId(id)).toBe(id);
  });

  test('EVERY id comes out well formed, non-empty-safe for the wire and at most RECORD_ID_MAX, and different ids stay different', () => {
    const out = SAMPLES.map(wellFormedId);
    for (const id of out) {
      expect(id.isWellFormed()).toBe(true);
      expect(id.length).toBeLessThanOrEqual(RECORD_ID_MAX);
    }
    expect(new Set(out).size).toBe(SAMPLES.length);
  });

  test('a broken id is its hex up to BROKEN_HEX_MAX characters, then a digest of the hex', () => {
    const short = wellFormedId('id-\ud800');
    expect(short.startsWith(BROKEN_ID_PREFIX)).toBe(true);
    expect(short).toBe(`${BROKEN_ID_PREFIX}0069` + '0064002dd800');
    const edge = `${'x'.repeat(BROKEN_HEX_MAX / 4 - 1)}\ud800`;
    expect(wellFormedId(edge).length).toBe(BROKEN_ID_PREFIX.length + BROKEN_HEX_MAX);
    expect(wellFormedId(`${edge}x`).startsWith(`${BROKEN_ID_PREFIX}sha256:`)).toBe(true);
  });

  test('a well-formed id over RECORD_ID_MAX becomes wf-long:sha256: and a digest', () => {
    expect(wellFormedId('x'.repeat(RECORD_ID_MAX + 1)).startsWith(LONG_ID_PREFIX)).toBe(true);
    expect(wellFormedId('x'.repeat(RECORD_ID_MAX))).toBe('x'.repeat(RECORD_ID_MAX));
  });

  test('a broken id and the same id with U+FFFD stay two ids (SQLite would make them one)', () => {
    expect(wellFormedId('k\ud800')).not.toBe(wellFormedId('k\ufffd'));
  });

  test('records, proofs, the record a gap stands in for and a partial reply use ONE mapping; a clean output is the same object', () => {
    const base = { cursor: '', consumed: 0 };
    const clean: TranslatorOutput = {
      ...base,
      registers: [{ register: 'partial', value: { recordId: 'a', text: 'x' } }],
      records: [{ recordId: 'a', kind: 'user' }],
      proofs: [{ key: 'k', recordId: 'a', via: 'transcript' }],
      gaps: [{ reason: 'reconnect', filledBy: 'a' }],
    };
    expect(wellFormedOutput(clean)).toBe(clean);
    const out = wellFormedOutput({
      ...base,
      registers: [
        { register: 'partial', value: { recordId: 'x\ud800', text: 'half' } },
        { register: 'partial', value: null },
      ],
      records: [{ recordId: 'x\ud800', kind: 'user' }],
      proofs: [{ key: 'k\ud800', recordId: 'x\ud800', via: 'transcript' }],
      gaps: [{ reason: 'reconnect', filledBy: 'x\ud800' }, { reason: 'too-large' }],
    });
    const mapped = wellFormedId('x\ud800');
    expect(out.records[0]?.recordId).toBe(mapped);
    expect(out.proofs[0]).toEqual({ key: 'k\ud800', recordId: mapped, via: 'transcript' });
    expect(out.gaps).toEqual([{ reason: 'reconnect', filledBy: mapped }, { reason: 'too-large' }]);
    expect(out.registers[0]).toEqual({ register: 'partial', value: { recordId: mapped, text: 'half' } });
    expect(out.registers[1]).toEqual({ register: 'partial', value: null });
  });

  test('a long well-formed partial or record id is mapped too', () => {
    const long = 'p'.repeat(RECORD_ID_MAX + 5);
    const out = wellFormedOutput({
      cursor: '',
      consumed: 0,
      registers: [{ register: 'partial', value: { recordId: long, text: 't' } }],
      records: [{ recordId: long, kind: 'user' }],
      proofs: [],
      gaps: [],
    });
    expect(out.records[0]?.recordId).toBe(wellFormedId(long));
    expect(out.registers[0]).toEqual({ register: 'partial', value: { recordId: wellFormedId(long), text: 't' } });
  });
});
