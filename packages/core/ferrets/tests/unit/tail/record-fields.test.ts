import { describe, expect, test } from 'bun:test';
import {
  MAX_RECORD_IMAGES,
  RecordFieldsSchema,
  appEntryOf,
  recordFieldsOf,
} from '../../../contract/tail/record-fields.ts';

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
});

describe('the rule for an MCP App entry', () => {
  const content = { app: { a: 1 }, call: 'c1' };
  test('only a Ferretry harness result with an app entry id and an object body is looked into', () => {
    expect(appEntryOf('ferretry-free', 's4:app', content)).toEqual(content);
    expect(appEntryOf('ferretry-strict', 't9:app+2', content)).toEqual(content);
    expect(appEntryOf('ferretry-free', 's4:app', {})).toEqual({ app: undefined, call: undefined });
  });

  test('another harness, another id, or a body that is not an object names no app, whatever it says', () => {
    expect(appEntryOf('claude-code', 's4:app', content)).toBeUndefined();
    expect(appEntryOf('ferretry-free', 's4:tool', content)).toBeUndefined();
    expect(appEntryOf('ferretry-free', undefined, content)).toBeUndefined();
    for (const body of [null, 'text', 3, [content]])
      expect(appEntryOf('ferretry-free', 's4:app', body)).toBeUndefined();
  });
});
