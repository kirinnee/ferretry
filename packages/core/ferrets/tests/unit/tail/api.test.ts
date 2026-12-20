import { describe, expect, test } from 'bun:test';
import type { TailRecord } from '../../../contract/index.ts';
import { WireRecordSchema, fromWire, toWire } from '../../../tail/lib/api.ts';

const full: TailRecord = {
  recordId: 'r1',
  version: { epoch: 2, seq: 7 },
  kind: 'tool-call',
  text: 'ls',
  tool: { name: 'bash', id: 'c1' },
  at: '2026-12-19T00:00:00.000Z' as TailRecord['at'],
};

describe('the tail wire shapes', () => {
  for (const source of [
    { via: 'transcript' as const, identity: '0123456789abcdef' },
    { via: 'transcript' as const, file: '/invented-cut', offset: 7, length: 70_000 },
  ])
    test('existing shortened-source metadata and a complete user identity survive the wire', () => {
      const record: TailRecord = { ...full, kind: 'user', source };
      expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(record)))))).toEqual(record);
    });

  test('malformed source evidence is refused instead of appearing complete', () => {
    for (const source of [
      { via: 'invented' },
      { via: 'transcript', length: -1 },
      { via: 'transcript', identity: 'a'.repeat(64) },
    ])
      expect(WireRecordSchema.safeParse({ ...toWire(full), source }).success).toBe(false);
  });

  test('a record crosses and comes back the same, with every optional field', () => {
    expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(full)))))).toEqual(full);
  });

  test('a record with none of the optional fields crosses without them', () => {
    const bare: TailRecord = { recordId: 'r2', version: { epoch: 1, seq: 1 }, kind: 'turn' };
    expect(toWire(bare)).toEqual({ recordId: 'r2', epoch: 1, seq: 1, kind: 'turn' });
    expect(fromWire(toWire(bare))).toEqual(bare);
  });

  test('a wire record with a bad kind or a negative version is refused', () => {
    expect(WireRecordSchema.safeParse({ recordId: 'a', epoch: 1, seq: -1, kind: 'turn' }).success).toBe(false);
    expect(WireRecordSchema.safeParse({ recordId: 'a', epoch: 1, seq: 1, kind: 'nope' }).success).toBe(false);
  });
});
