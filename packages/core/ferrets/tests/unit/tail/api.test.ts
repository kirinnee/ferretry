import { describe, expect, test } from 'bun:test';
import type { TailRecord } from '../../../contract/index.ts';
import { MAX_RECORD_IMAGES, RecordFieldsSchema } from '../../../contract/tail/record-fields.ts';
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

  test('an error record crosses and comes back the same', () => {
    const failed: TailRecord = {
      recordId: 'e1',
      version: { epoch: 1, seq: 3 },
      kind: 'error',
      text: 'rate limit reached',
    };
    expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(failed)))))).toEqual(failed);
  });

  test('a note and a row with every contract field cross and come back the same', () => {
    const row: TailRecord = {
      recordId: 't1',
      version: { epoch: 1, seq: 4 },
      kind: 'tool-result',
      text: 'done',
      tool: { name: 'chart', id: 'c9' },
      by: 'harness',
      source: { via: 'transcript', identity: '0123456789abcdef', offset: 120, length: 340 },
      clipped: 70_000,
      images: ['image/png', 'image/webp'],
      failed: true,
      app: {
        server: 'demo',
        tool: 'chart',
        resourceUri: 'ui://demo/chart',
        sha256: 'a'.repeat(64),
        bytes: 12,
        csp: { connectDomains: ['example.test'] },
        prefersBorder: true,
      },
    };
    expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(row)))))).toEqual(row);
    const note: TailRecord = {
      recordId: 'n1',
      version: { epoch: 1, seq: 5 },
      kind: 'note',
      text: '/clear',
      by: 'command',
    };
    expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(note)))))).toEqual(note);
  });

  test('the send proof (sent) crosses the wire and comes back: it is for the daemon only', () => {
    const sent: TailRecord = {
      recordId: 'u1',
      version: { epoch: 1, seq: 2 },
      kind: 'user',
      text: 'hi',
      sent: { key: 'send-1', via: 'protocol-echo' },
    };
    expect(fromWire(WireRecordSchema.parse(JSON.parse(JSON.stringify(toWire(sent)))))).toEqual(sent);
    const base = { recordId: 'a', epoch: 1, seq: 1, kind: 'user' };
    for (const bad of [
      { key: '', via: 'transcript' },
      { key: 'k'.repeat(257), via: 'transcript' },
      { key: 'k', via: 'pane' },
    ])
      expect(WireRecordSchema.safeParse({ ...base, sent: bad }).success).toBe(false);
  });

  test('a wire record with a path in its place, a bad identity, a bad picture or an app that says more than it may is refused', () => {
    const base = { recordId: 'a', epoch: 1, seq: 1, kind: 'user' };
    const refused = (extra: object) => WireRecordSchema.safeParse({ ...base, ...extra }).success;
    expect(refused({ source: { via: 'transcript', offset: 1, length: 2, file: '/home/x.jsonl' } })).toBe(false);
    expect(refused({ source: { via: 'transcript', identity: 'ABC', offset: 1, length: 2 } })).toBe(false);
    expect(refused({ source: { via: 'pane', offset: 1, length: 2 } })).toBe(false);
    expect(refused({ images: ['text/plain'] })).toBe(false);
    expect(refused({ failed: false })).toBe(false);
    expect(refused({ by: 'someone' })).toBe(false);
    expect(
      refused({ app: { server: 'x', tool: 'y', resourceUri: 'https://x', sha256: 'a'.repeat(64), bytes: 1 } }),
    ).toBe(false);
  });

  test('a line names at most as many pictures as a handle can count', () => {
    const images = Array.from({ length: MAX_RECORD_IMAGES + 1 }, () => 'image/png');
    expect(RecordFieldsSchema.shape.images.safeParse(images).success).toBe(false);
    expect(RecordFieldsSchema.shape.images.safeParse(images.slice(1)).success).toBe(true);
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

test('the attach on the wire may name the session of a database, and a session is never empty or enormous', () => {
  const plain = { ferretId: 'oak', harness: 'opencode', file: '/h/opencode.db', format: 'opencode-db' };
  expect(AttachSchema.parse({ ...plain, session: 'ses_1' })).toEqual({ ...plain, session: 'ses_1' });
  expect(AttachSchema.safeParse({ ...plain, session: '' }).success).toBe(false);
  expect(AttachSchema.safeParse({ ...plain, session: 's'.repeat(257) }).success).toBe(false);
});
