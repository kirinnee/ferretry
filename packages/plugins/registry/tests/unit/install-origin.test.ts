/**
 * What Registry sends when it installs an item, read by EVERY schema that stores it. Each owner keeps a copy of the shape (a
 * contract imports no other plugin's), so only this test sees them drift apart.
 */
import { describe, expect, test } from 'bun:test';
import { McpItemSchema } from '@ferretry/plugin-mcp/contract';
import { RegistryProvenanceSchema as RuntimesProvenanceSchema } from '@ferretry/plugin-runtimes/contract';
import { SkillsItemSchema } from '@ferretry/plugin-skills/contract';
import { RegistryProvenanceSchema } from '../../contract/wire/index.ts';

const SENT = RegistryProvenanceSchema.parse({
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
