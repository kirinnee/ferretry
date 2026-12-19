import { describe, expect, test } from 'bun:test';
import { schemaHash } from '../../worker-db/ops.ts';
import { pinPluginSchema } from '../../worker-db/schema-pin.ts';

const A = 'CREATE TABLE cards (id INTEGER PRIMARY KEY)';
const B = 'CREATE INDEX cards_id ON cards (id)';
const pin = (plugin: readonly string[]) => ({ length: plugin.length, hash: schemaHash(plugin) });

describe('pinPluginSchema: while a format step is live the plugin list does not move (CORE-76b review)', () => {
  test('the list a release pinned passes', () => {
    expect(() => pinPluginSchema({ name: 'board', plugin: [A], pin: pin([A]) })).not.toThrow();
  });

  test('a CREATE appended to the plugin list instead of the end of `add` fails, and says where it goes', () => {
    let message = '';
    try {
      pinPluginSchema({ name: 'board', plugin: [A, B], pin: pin([A]) });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('board');
    expect(message).toContain('append new CREATEs to the end of add');
    expect(message).toContain('1 → 2'); // the length it was and is
  });

  test('an edited statement of the same length fails too', () => {
    expect(() =>
      pinPluginSchema({ name: 'board', plugin: ['CREATE TABLE cards (id INTEGER)'], pin: pin([A]) }),
    ).toThrow('append new CREATEs to the end of add');
  });

  test('a pin with no hash is refused: the pin is the list and its hash, both', () => {
    expect(() => pinPluginSchema({ name: 'board', plugin: [A], pin: { length: 1, hash: '' } })).toThrow('hash');
  });
});
