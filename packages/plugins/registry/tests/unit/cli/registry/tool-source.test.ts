import { expect, test } from 'bun:test';
import { readToolSource } from '../../../../cli/lib/registry/tool-source.ts';
import type { RegistryItemSource } from '../../../../contract/wire/index.ts';

const source = {
  kind: 'tool',
  name: 'cloud',
  package: {
    source: {
      type: 'public',
      url: 'https://example.invalid/tool',
      namespace: 'example/tools',
      revision: '1',
      signedByPerson: false,
    },
    pin: { digest: `sha256:${'0'.repeat(64)}`, size: 1, publishedAt: '2026-10-31T09:00:00.000Z' },
    license: 'MIT',
    parts: [{ id: 'tools', kind: 'tool', name: 'Cloud', payload: { tools: [] } }],
  },
} satisfies Extract<RegistryItemSource, { kind: 'tool' }>;

test('reads bounded tool source bytes and sends no machine path', async () => {
  const text = JSON.stringify(source);
  const calls: unknown[] = [];
  const actual = await readToolSource(
    {
      size: async path => {
        calls.push(path);
        return text.length;
      },
      read: async (_path, cap) => {
        calls.push(cap);
        return text;
      },
    },
    '/work/source.json',
  );
  expect(actual).toEqual(source);
  expect(JSON.stringify(actual)).not.toContain('/work/source.json');
  expect(calls).toHaveLength(2);
});

test('oversize, unreadable, non-JSON, unknown fields and other kinds stop at the CLI boundary', async () => {
  let reads = 0;
  await expect(
    readToolSource(
      {
        size: async () => 3 * 1024 * 1024,
        read: async () => {
          reads++;
          return '';
        },
      },
      'too-big',
    ),
  ).rejects.toThrow('too large');
  expect(reads).toBe(0);
  for (const text of [
    '{',
    JSON.stringify({ kind: 'skill', skill: 'demo' }),
    JSON.stringify({ ...source, path: '/private' }),
  ])
    await expect(readToolSource({ size: async () => text.length, read: async () => text }, 'source')).rejects.toThrow();
  await expect(
    readToolSource(
      {
        size: async () => {
          throw new Error('unreadable');
        },
        read: async () => '',
      },
      'source',
    ),
  ).rejects.toThrow('unreadable');
});
