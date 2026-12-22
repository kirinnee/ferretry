import { describe, expect, test } from 'bun:test';
import { MAX_RECORD_IMAGES, RecordFieldsSchema, recordFieldsOf } from '../../../contract/tail/record-fields.ts';

describe('the row contract fields', () => {
  test('a value that is not an object has no fields', () => {
    for (const held of [undefined, null, 4, 'x', []]) expect(recordFieldsOf(held)).toEqual({});
  });

  test('each field is read on its own', () => {
    const app = { server: 's', tool: 't', resourceUri: 'ui://s/t', sha256: 'b'.repeat(64), bytes: 3 };
    expect(recordFieldsOf({ by: 'command', clipped: 0, images: [], failed: true, app, other: 1 })).toEqual({
      by: 'command',
      clipped: 0,
      images: [],
      failed: true,
      app,
    });
  });

  test('a pasted-in key the contract does not name is not carried, and a field that does not fit is skipped', () => {
    expect(recordFieldsOf({ by: 'nobody', source: { via: 'transcript', offset: 1, length: 1, path: '/x' } })).toEqual(
      {},
    );
  });

  test('a line names at most as many pictures as a handle can count', () => {
    const images = Array.from({ length: MAX_RECORD_IMAGES + 1 }, () => 'image/png');
    expect(RecordFieldsSchema.shape.images.safeParse(images).success).toBe(false);
    expect(RecordFieldsSchema.shape.images.safeParse(images.slice(1)).success).toBe(true);
  });

  test('startedAt is optional both ways: a row with it reads in a reader that does not know it, and a row without it reads in one that does', () => {
    const withIt = { failed: true, startedAt: '2026-12-22T09:00:00.250Z' };
    expect<unknown>(recordFieldsOf(withIt)).toEqual(withIt);
    expect<unknown>(recordFieldsOf({ failed: true })).toEqual({ failed: true });
    expect<unknown>(recordFieldsOf({ startedAt: 'yesterday' })).toEqual({}); // not a time: left out, the row stays
    // an older reader is the same schema without the field: it ignores what it does not know
    const older = RecordFieldsSchema.omit({ startedAt: true });
    expect(older.safeParse(withIt)).toEqual({ success: true, data: { failed: true } });
  });
});
