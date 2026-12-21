/**
 * What Registry sends when it installs an item, read by EVERY schema that stores it. Each owner keeps a copy of the shape (a
 * contract imports no other plugin's), so only this test sees them drift apart.
 */
import { describe, expect, test } from 'bun:test';
import { McpItemSchema } from '@ferretry/plugin-mcp/contract';
import { RegistryProvenanceSchema as RuntimesProvenanceSchema } from '@ferretry/plugin-runtimes/contract';
import { SkillsItemSchema } from '@ferretry/plugin-skills/contract';
import { RegistryProvenanceSchema } from '../../contract/wire/index.ts';

const parsedOrigin = RegistryProvenanceSchema.parse({
  publisher: `fy_daemon_${'A'.repeat(43)}`,
  publisherName: 'studio-mac',
  registryId: `cat_${'A'.repeat(22)}`,
  registryName: 'Team skills',
  itemId: `itm_${'A'.repeat(22)}`,
  kind: 'skill',
  name: 'pdf-tools',
  version: 2,
  digest: `sha256:${'0'.repeat(64)}`,
});
if (parsedOrigin.source !== 'registry') throw new Error('expected the registry sample');
const SENT = parsedOrigin;
const { registryId: catalogId, registryName: catalogName, ...same } = SENT;
/** The same origin as a file from before the rename, or from 4.x, spells it. */
const BEFORE = { ...same, catalogId, catalogName };

const STORED = [
  ['a skills item', (installedFrom: unknown) => SkillsItemSchema.parse({ items: ['pdf-tools'], installedFrom })],
  ['an MCP item', (installedFrom: unknown) => McpItemSchema.parse({ command: 'run', installedFrom })],
] as const;

describe('where an item came from', () => {
  for (const [what, read] of STORED) {
    test(`${what} takes exactly what Registry sends, and an older file's names`, () => {
      expect(read(SENT).installedFrom).toEqual(SENT as never);
      expect(read(BEFORE).installedFrom).toEqual(SENT as never);
      expect(read(undefined).installedFrom).toBeUndefined();
      expect(() => read({ ...SENT, extra: true })).toThrow();
      expect(() => read({ ...same, registryId: SENT.registryId })).toThrow();
    });
  }

  test('the runtimes list shows it under the same names', () => {
    expect(RuntimesProvenanceSchema.parse(SENT)).toEqual(SENT);
  });
});

import { InstalledFromSchema } from '@ferretry/plugin-mcp/contract';
import { RegistryProvenanceSchema as RuntimeProvenanceSchema } from '@ferretry/plugin-runtimes/contract';
const registry = {
  source: 'registry',
  publisher: `fy_daemon_${'D'.repeat(43)}`,
  publisherName: 'Example publisher',
  registryId: `cat_${'B'.repeat(22)}`,
  registryName: 'Examples',
  itemId: `itm_${'C'.repeat(22)}`,
  kind: 'mcp',
  name: 'example',
  version: 1,
  digest: `sha256:${'0'.repeat(64)}`,
};
const publicItem = {
  source: 'public',
  url: `https://github.com/example/project/tree/${'a'.repeat(40)}/example`,
  namespace: 'example/project',
  revision: 'a'.repeat(40),
  signedByPerson: false,
  sourceKey: 'github:example/project/example',
  kind: 'skill',
  name: 'example',
  digest: `sha256:${'1'.repeat(64)}`,
  find: { list: 'example-list', name: 'Examples', key: 'example' },
};

for (const [name, schema] of [
  ['Registry', RegistryProvenanceSchema],
  ['Runtimes', RuntimeProvenanceSchema],
  ['MCP', InstalledFromSchema],
  [
    'Skills item',
    {
      parse: (installedFrom: unknown) => SkillsItemSchema.parse({ items: ['example'], installedFrom }).installedFrom,
      safeParse: (installedFrom: unknown) => SkillsItemSchema.safeParse({ items: ['example'], installedFrom }),
    },
  ],
  [
    'MCP item',
    {
      parse: (installedFrom: unknown) => McpItemSchema.parse({ command: 'run', installedFrom }).installedFrom,
      safeParse: (installedFrom: unknown) => McpItemSchema.safeParse({ command: 'run', installedFrom }),
    },
  ],
] as const) {
  test(`${name} drops query values when reading public source metadata`, () => {
    expect<unknown>(schema.parse({ ...publicItem, url: `${publicItem.url}?download=private-marker` })).toEqual(
      publicItem,
    );
  });
  test(`${name} reads the same two source-tagged provenance samples without changing their facts`, () => {
    expect<unknown>(schema.parse(registry)).toEqual(registry);
    expect<unknown>(schema.parse(publicItem)).toEqual(publicItem);
    const { registryId: _registryId, registryName: _registryName, ...signed } = registry;
    const link = { ...signed, source: 'link', linkId: `lnk_${'L'.repeat(22)}` };
    expect<unknown>(schema.parse(link)).toEqual(link);
    for (const extra of [
      { key: 'A'.repeat(43) },
      { bundleId: 'A'.repeat(22) },
      { registryId: registry.registryId },
      { kind: 'plugin' },
    ])
      expect(schema.safeParse({ ...link, ...extra }).success).toBe(false);
  });
  test(`${name} reads a stored setup without a source tag as registry`, () => {
    const { source: _source, ...legacy } = registry;
    expect<unknown>(schema.parse(legacy)).toEqual(registry);
  });
  test(`${name} refuses unknown sources, hybrid claims and public code plugins`, () => {
    for (const value of [
      { ...publicItem, source: 'other' },
      { ...publicItem, publisher: registry.publisher },
      { ...publicItem, signedByPerson: true },
      { ...publicItem, kind: 'plugin' },
      { ...registry, url: publicItem.url },
      { ...publicItem, source: undefined },
      { ...publicItem, url: 'http://example.com/SKILL.md' },
      { ...publicItem, url: 'https://example.com:444/SKILL.md' },
      { ...publicItem, url: 'https://person@example.com/SKILL.md' },
      { ...publicItem, url: 'https://example.com/SKILL.md#part' },
    ])
      expect(schema.safeParse(value).success).toBe(false);
  });
}
