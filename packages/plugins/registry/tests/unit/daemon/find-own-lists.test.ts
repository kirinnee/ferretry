import { describe, expect, test } from 'bun:test';
import type { RegistryInstallList } from '../../../contract/wire/registry-install.ts';
import type { OwnedRegistryList } from '../../../contract/wire/shared-registry-owner.ts';
import { findInstalledFacts, findOwnLists } from '../../../daemon/lib/find/own-lists.ts';

const MINE = `cat_${'M'.repeat(22)}`;
const THEIRS = `cat_${'T'.repeat(22)}`;

const item = (itemId: string, over: Record<string, unknown> = {}) => ({
  itemId,
  kind: 'skill',
  name: itemId,
  summary: `about ${itemId}`,
  current: 3,
  versions: [{ version: 3 }],
  ...over,
});

const registries = async () =>
  ({
    publisher: 'me',
    registries: [
      {
        id: MINE,
        name: 'Team',
        items: [
          item('kept'),
          item('older-daemon', { current: undefined, versions: [{ version: 1 }, { version: 2 }] }),
          item('gone', { withdrawnAt: '2026-12-01T00:00:00Z' }),
          item('file', { kind: 'artifact' }),
        ],
      },
    ],
  }) as unknown as OwnedRegistryList;

const install = (itemId: string, version: number, over: Record<string, unknown> = {}) => ({
  provenance: {
    source: 'registry',
    publisher: 'them',
    registryId: THEIRS,
    registryName: 'Theirs',
    itemId,
    kind: 'mcp',
    name: itemId,
    version,
    ...over,
  },
});

describe('your own items', () => {
  test('are one list per registry of yours, and one per registry you downloaded from', async () => {
    const own = await findOwnLists({
      registries,
      installs: async () =>
        ({
          installs: [
            install('theirs', 2),
            install('theirs', 5),
            install('theirs', 1),
            install('blob', 1, { kind: 'artifact' }),
            install('kept', 3, { registryId: MINE, registryName: 'Team' }),
          ],
        }) as unknown as RegistryInstallList,
    });
    const rows = await Promise.all(
      own.sources.map(async source => [
        source.id,
        source.name,
        source.type,
        (await source.page(undefined, new AbortController().signal)).entries,
      ]),
    );
    expect(rows).toEqual([
      [
        MINE,
        'Team',
        'yours',
        [
          { key: 'kept', kind: 'skill', name: 'kept', summary: 'about kept', version: '3' },
          { key: 'older-daemon', kind: 'skill', name: 'older-daemon', summary: 'about older-daemon', version: '2' },
        ],
      ],
      [THEIRS, 'Theirs', 'joined', [{ key: 'theirs', kind: 'mcp', name: 'theirs', version: '5' }]],
    ]);
    expect(own.sources.map(source => source.publisher)).toEqual(['me', 'them']);
    expect(own.installed).toContainEqual({ match: `registry:${THEIRS}/theirs`, version: '5' });
    expect(own.installed).toContainEqual({ match: `registry:${MINE}/kept`, version: '3' });
  });
});

test('live install facts keep the newest version without reading a registry', () => {
  const facts = findInstalledFacts({
    installs: [install('x', 1), install('x', 3), install('x', 2)],
  } as unknown as RegistryInstallList);
  expect(facts).toEqual([{ match: `registry:${THEIRS}/x`, version: '3' }]);
});

test('public install facts mark only their exact list entry; a direct download invents no list', () => {
  const publicOrigin = { source: 'public', revision: '2.3.4', find: { list: 'mcp', key: 'io.example/weather' } };
  expect(
    findInstalledFacts({
      installs: [{ provenance: publicOrigin }, { provenance: { ...publicOrigin, find: undefined } }],
    } as unknown as RegistryInstallList),
  ).toEqual([{ match: 'public:mcp/io.example/weather', version: '2.3.4' }]);
});
