import { expect, test } from 'bun:test';
import { originLine } from '../../../daemon/lib/stored/origin.ts';
import { InstalledFromSchema } from '../../../contract/installed-from.ts';
import type { McpItem } from '../../../contract/index.ts';

test('a public stored server names only its host, never its path, port or query', () => {
  const origin: McpItem['installedFrom'] = {
    source: 'public',
    url: 'https://example.org:8443/private/registry.json?download=private-marker',
    namespace: 'io.example/weather',
    revision: '2.3.4',
    signedByPerson: false,
    sourceKey: 'public-weather',
    kind: 'mcp',
    name: 'weather',
    digest: `sha256:${'a'.repeat(64)}`,
  };
  expect(originLine(origin)).toBe('From example.org, not signed by a person');
});

test('a registry origin names its registry, and an owner-added server has no origin line', () => {
  const origin = InstalledFromSchema.parse({
    source: 'registry',
    publisher: `fy_daemon_${'p'.repeat(43)}`,
    publisherName: 'Ines',
    registryId: `cat_${'r'.repeat(22)}`,
    registryName: 'Team tools',
    itemId: `itm_${'i'.repeat(22)}`,
    kind: 'mcp',
    name: 'weather',
    version: 1,
    digest: `sha256:${'a'.repeat(64)}`,
  });
  expect(originLine(origin)).toBe('Team tools');
  expect(originLine(undefined)).toBeUndefined();
});

test('a stored download names its signer with the fingerprint, without claiming registry membership', () => {
  const origin = InstalledFromSchema.parse({
    source: 'link',
    publisher: `fy_daemon_${'p'.repeat(43)}`,
    publisherName: 'Ines',
    linkId: `lnk_${'l'.repeat(22)}`,
    itemId: `itm_${'i'.repeat(22)}`,
    kind: 'mcp',
    name: 'weather',
    version: 1,
    digest: `sha256:${'a'.repeat(64)}`,
  });
  expect(originLine(origin)).toBe('From a link, signed by Ines (pppppppppp)');
});
