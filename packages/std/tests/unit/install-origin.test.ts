import { describe, expect, test } from 'bun:test';
import { installOrigin } from '../../src/index.ts';

const REST = { publisher: 'fy_daemon_x', itemId: 'itm_x', version: 2 };

describe('installOrigin', () => {
  test('reads the names from before the rename as today’s, and leaves the rest alone', () => {
    expect(installOrigin({ ...REST, catalogId: 'cat_x', catalogName: 'Team' })).toEqual({
      ...REST,
      registryId: 'cat_x',
      registryName: 'Team',
    });
  });

  test('when a patch left both spellings, today’s names win', () => {
    expect(
      installOrigin({ ...REST, catalogId: 'cat_old', registryId: 'cat_new', catalogName: 'Old', registryName: 'New' }),
    ).toEqual({ ...REST, registryId: 'cat_new', registryName: 'New' });
    expect(installOrigin({ catalogName: 'Old' })).toEqual({ registryName: 'Old' });
    expect(installOrigin({ catalogId: 'cat_old' })).toEqual({ registryId: 'cat_old' });
  });

  test('anything else is handed on as it is, for the schema to judge', () => {
    const today = { ...REST, registryId: 'cat_x' };
    expect(installOrigin(today)).toBe(today);
    for (const value of [undefined, null, 'text', 7, ['catalogId']]) expect(installOrigin(value)).toBe(value as never);
  });
});
