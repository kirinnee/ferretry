/**
 * The two kernel files that now have a schema record (`kernel:plugins-accepted.json`, `kernel:fence-departed.json`): the reader takes
 * each BY the schema it exports, and what is accepted is what the hand-written readers accepted before, word for word. The old
 * checks are kept here as the oracle; every file below must get the same answer from both.
 */
import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import type { HostFs } from '../../../host/adapters/node-fs.ts';
import { readAcceptedPlugins, PluginsAcceptedSchema } from '../../../host/accepted-plugins.ts';
import { DepartedCheckpointSchema } from '../../../host/fence-departed.ts';

const fsWith = (text: string | undefined): HostFs =>
  ({
    readText: async () => {
      if (text === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      return text;
    },
  }) as unknown as HostFs;

/** The reader as it was before the schema: a hand cast beside the file. */
const oldAccepted = (text: string | undefined): readonly string[] | undefined => {
  try {
    if (text === undefined) throw new Error();
    const parsed = JSON.parse(text) as { readonly format?: unknown; readonly enabled?: unknown };
    if (parsed.format !== 1 || !Array.isArray(parsed.enabled)) return undefined;
    return [...new Set(parsed.enabled.filter((id): id is string => typeof id === 'string'))];
  } catch {
    return undefined;
  }
};

const ACCEPTED_FILES: readonly (readonly [string, string | undefined])[] = [
  ['today: format 1 and the set', JSON.stringify({ format: 1, enabled: ['a', 'b'] }, null, 2)],
  ['an empty set', JSON.stringify({ format: 1, enabled: [] })],
  ['a member that is not a text is dropped', JSON.stringify({ format: 1, enabled: ['a', 1, null, 'b'] })],
  ['a field too many', JSON.stringify({ format: 1, enabled: ['a'], note: 'x' })],
  ['another format', JSON.stringify({ format: 2, enabled: ['a'] })],
  ['format as a text', JSON.stringify({ format: '1', enabled: ['a'] })],
  ['no set', JSON.stringify({ format: 1 })],
  ['a set that is not a list', JSON.stringify({ format: 1, enabled: { a: true } })],
  ['an empty file', ''],
  ['a broken file', '{"format":1,"enabled":['],
  ['null', 'null'],
  ['a list', '[]'],
  ['a number', '7'],
  ['no file', undefined],
];

for (const [name, text] of ACCEPTED_FILES)
  test(`plugins-accepted: ${name}: the same answer as before`, async () => {
    const now = await readAcceptedPlugins(fsWith(text), '/home');
    const before = oldAccepted(text);
    expect(now === undefined ? undefined : [...now]).toEqual(before as string[] | undefined);
  });

test('plugins-accepted: the exported schema is the one the reader uses', () => {
  expect(PluginsAcceptedSchema.safeParse({ format: 1, enabled: [] }).success).toBe(true);
  expect(PluginsAcceptedSchema.safeParse({ format: 2, enabled: [] }).success).toBe(false);
});

const LIMIT = 262_144;
const sum = (places: unknown, closed: unknown): string =>
  createHash('sha256').update(JSON.stringify({ places, closed })).digest('hex');
const oldRowOk = (row: unknown): boolean => {
  if (
    !Array.isArray(row) ||
    row.length !== 4 ||
    row.some(value => typeof value !== 'string') ||
    !/^\d+$/u.test(row[0]) ||
    !/^\d+$/u.test(row[1]) ||
    !/^\d+$/u.test(row[2]) ||
    row[3].startsWith('/') ||
    row[3].split('/').some((part: string) => part === '..' || part === '.' || part === '') ||
    row[3].includes('\0') ||
    Buffer.byteLength(JSON.stringify(row)) > 16 * 1024
  )
    return false;
  return true;
};
/** The checkpoint check as it was before the schema (the checks of the load, in the order they were made). */
const oldCheckpointAccepts = (saved: unknown): boolean => {
  const found = saved as { format?: unknown; places?: unknown; closed?: unknown; checksum?: unknown } | null;
  try {
    if (
      found === null ||
      found.format !== 1 ||
      !Array.isArray(found.places) ||
      found.places.length > LIMIT ||
      !Array.isArray(found.closed) ||
      found.closed.length > LIMIT ||
      found.checksum !== sum(found.places, found.closed)
    )
      return false;
    for (const value of found.closed) if (typeof value !== 'string' || !/^\d+$/u.test(value)) return false;
    return found.places.every(oldRowOk);
  } catch {
    return false;
  }
};

const rowA = ['64769', '1204', '1766900000000000000', 'state/holder/tokens.json'];
const rowB = ['64769', '1205', '0', 'state/holder/other.json'];
const whole = (places: unknown[], closed: unknown[], more: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: 1,
  places,
  closed,
  checksum: sum(places, closed),
  ...more,
});
const CHECKPOINTS: readonly (readonly [string, unknown])[] = [
  ['today: rows and closed devices with their checksum', whole([rowA, rowB], ['64769'])],
  ['an empty one: no rows, no closed', whole([], [])],
  ['a field too many', whole([rowA], [], { extra: 1 })],
  ['another format', { ...whole([rowA], []), format: 2 }],
  ['a checksum that does not hold', { ...whole([rowA], []), checksum: 'f'.repeat(64) }],
  ['no checksum', { format: 1, places: [], closed: [] }],
  ['a checksum that is not a text', { ...whole([], []), checksum: 7 }],
  ['a row with five pieces', whole([[...rowA, 'x']], [])],
  ['a row with a piece that is not a text', whole([['64769', 1204, '0', 'state/a.json']], [])],
  ['a row with a device that is not digits', whole([['x', '1', '0', 'state/a.json']], [])],
  ['a row whose device is "x"', whole([['x', '1', '0', 'state/a.json']], [])],
  ['a row whose device is "-5"', whole([['-5', '1', '0', 'state/a.json']], [])],
  ['a row whose device is empty', whole([['', '1', '0', 'state/a.json']], [])],
  ['a row whose inode is "x"', whole([['1', 'x', '0', 'state/a.json']], [])],
  ['a row whose inode is "-5"', whole([['1', '-5', '0', 'state/a.json']], [])],
  ['a row whose inode is empty', whole([['1', '', '0', 'state/a.json']], [])],
  ['a row whose birth is "x"', whole([['1', '1', 'x', 'state/a.json']], [])],
  ['a row whose birth is "-5"', whole([['1', '1', '-5', 'state/a.json']], [])],
  ['a row whose birth is empty', whole([['1', '1', '', 'state/a.json']], [])],
  ['a row with a path from the root', whole([['1', '1', '0', '/etc/passwd']], [])],
  ['a row with a path that climbs', whole([['1', '1', '0', 'state/../a.json']], [])],
  ['a row with an empty piece in its path', whole([['1', '1', '0', 'state//a.json']], [])],
  ['a row with a nul in its path', whole([['1', '1', '0', 'state/a\0.json']], [])],
  ['a row that is too long', whole([['1', '1', '0', `state/${'a'.repeat(16 * 1024)}`]], [])],
  ['a closed device that is not digits', whole([], ['64769', 'x'])],
  ['a closed device that is a number', whole([], [64769])],
  ['places that are not a list', { format: 1, places: {}, closed: [], checksum: sum({}, []) }],
  ['null', null],
  ['a list', []],
  ['a number', 7],
  ['a text', 'x'],
  [
    'closed devices at the limit',
    whole(
      [],
      Array.from({ length: LIMIT }, () => '1'),
    ),
  ],
  [
    'closed devices one over the limit',
    whole(
      [],
      Array.from({ length: LIMIT + 1 }, () => '1'),
    ),
  ],
];

for (const [name, saved] of CHECKPOINTS)
  test(`fence-departed checkpoint: ${name}: the same answer as before`, () => {
    expect(DepartedCheckpointSchema.safeParse(saved).success).toBe(oldCheckpointAccepts(saved));
  });
