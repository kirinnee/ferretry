import { describe, expect, test } from 'bun:test';
import type { TailRecord } from '../../../contract/index.ts';
import { AttachSchema, WireRecordSchema, fromWire, toWire } from '../../../tail/lib/api.ts';

const full: TailRecord = {
  recordId: 'r1',
  version: { epoch: 2, seq: 7 },
  kind: 'tool-call',
  text: 'ls',
  tool: { name: 'bash', id: 'c1' },
  at: '2026-12-19T00:00:00.000Z' as TailRecord['at'],
};

describe('the tail wire shapes', () => {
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

test('the attach on the wire carries what the file is, and may leave it unsaid', () => {
  const plain = { ferretId: 'oak', harness: 'kiro', file: '/h/a.jsonl' };
  expect(AttachSchema.parse(plain)).toEqual(plain);
  expect(AttachSchema.parse({ ...plain, format: 'acp-v1' })).toEqual({ ...plain, format: 'acp-v1' });
});
