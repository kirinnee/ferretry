import { describe, expect, test } from 'bun:test';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { ProfileLayerOutcome } from '@ferretry/plugin-runtimes/contract';
import type { McpItem } from '../../../contract/index.ts';
import { McpStoredListSchema } from '../../../contract/stored.ts';
import { itemDigest, shownCandidate } from '../../../daemon/lib/adopt/service.ts';
import { type McpLoginProfile, SessionMcpRefusal } from '../../../daemon/lib/session/service.ts';
import { McpStoredService } from '../../../daemon/lib/stored/service.ts';
import { OWNER, profile, refusalOf } from '../adopt/support.ts';

const KEY = new Uint8Array(32).fill(9);
const CHANGED = 'This changed since you looked. Read the list again.';
const ACME: McpItem = { command: 'npx', args: ['acme-server'], env: { ACME_TOKEN: '${secret:MCPKEY_ACME}' } };
const WEB: McpItem = { url: 'https://mcp.example.test/sse' };

function world(start: { items?: Record<string, McpItem>; profiles?: McpLoginProfile[] | null } = {}) {
  const state = {
    items: new Map(Object.entries(start.items ?? { acme: ACME })),
    profiles: start.profiles === null ? undefined : (start.profiles ?? [profile('work'), profile('home')]),
    writes: [] as { name: string; patch: Readonly<Record<string, unknown>>; ifMatch: string }[],
    layered: [] as string[],
    unlayered: [] as string[],
    outcome: undefined as ConfigWriteOutcome | undefined,
    unlayerOutcome: { kind: 'written', profiles: [] } as ProfileLayerOutcome,
    layerFails: new Map<string, Error>(),
    waiting: undefined as readonly string[] | undefined,
  };
  const service = new McpStoredService({
    key: KEY,
    items: () => state.items,
    profiles: async () => state.profiles,
    show: async declaration => await shownCandidate(declaration, new Set(), async text => text),
    etag: async name => `disk-${name}`,
    waiting: () => state.waiting,
    write: async (name, patch, ifMatch) => {
      state.writes.push({ name, patch, ifMatch });
      return state.outcome ?? { kind: 'written', etag: 'e2', loosened: [] };
    },
    layer: async (chosen, layer) => {
      const failure = state.layerFails.get(chosen.name);
      if (failure !== undefined) throw failure;
      state.layered.push(`${chosen.name}:${layer}`);
    },
    unlayer: async layer => {
      state.unlayered.push(layer);
      return state.unlayerOutcome;
    },
  });
  const etag = (name = 'acme'): string => itemDigest(KEY, name, state.items.get(name) as McpItem);
  return { state, service, etag };
}

describe('the stored server list', () => {
  test('lists every item by name, with what it runs, who has it and where it came from', async () => {
    const installed: McpItem = {
      ...WEB,
      installedFrom: {
        source: 'registry',
        publisher: 'p',
        publisherName: 'Ines',
        registryId: 'r1',
        registryName: 'Team tools',
        itemId: 'i1',
        kind: 'mcp',
        name: 'web',
        version: 2,
        digest: `sha256:${'a'.repeat(64)}`,
      },
    };
    const { service, etag } = world({
      items: { web: installed, acme: { ...ACME, everywhere: true } },
      profiles: [profile('work', ['mcp/web'])],
    });
    const listed = McpStoredListSchema.parse(await service.list());
    expect(listed.runtimes).toBe(true);
    expect(listed.profiles).toEqual(['work']);
    expect(listed.servers.map(server => server.name)).toEqual(['acme', 'web']);
    expect(listed.servers[0]).toMatchObject({ everywhere: true, profiles: [], command: 'npx', args: ['acme-server'] });
    expect(listed.servers[0]?.origin).toBeUndefined();
    expect(listed.servers[1]).toMatchObject({
      url: WEB.url,
      profiles: ['work'],
      origin: 'Team tools',
      etag: etag('web'),
    });
  });

  test('says Runtimes is off, and offers no profile then', async () => {
    const { service } = world({ profiles: null });
    expect(await service.list()).toMatchObject({ runtimes: false, profiles: [] });
  });
});

describe('turning a stored server on and off', () => {
  test('every ferret writes only `everywhere`, pinned to the file as it was', async () => {
    const { service, state, etag } = world();
    const used = await service.use('acme', { etag: etag(), everywhere: true }, OWNER);
    expect(used).toEqual({ name: 'acme', everywhere: true, profiles: [], held: [] });
    expect(state.writes).toEqual([{ name: 'acme', patch: { everywhere: true }, ifMatch: 'disk-acme' }]);
    expect(state.layered).toEqual([]);
  });

  test('a server changed since it was shown is refused and nothing is written', async () => {
    const { service, state, etag } = world();
    const seen = etag();
    state.items.set('acme', { ...ACME, args: ['another-server'] });
    const refusal = await refusalOf(service.use('acme', { etag: seen, everywhere: true }, OWNER));
    expect(refusal.message).toBe(CHANGED);
    expect(refusal.status).toBe(409);
    expect(state.writes).toEqual([]);
    expect(state.layered).toEqual([]);
  });

  test('a removed server, and a file that moved before the write, read the same way', async () => {
    const { service, state, etag } = world();
    const seen = etag();
    state.outcome = { kind: 'conflict' } as ConfigWriteOutcome;
    expect((await refusalOf(service.use('acme', { etag: seen, everywhere: true }, OWNER))).message).toBe(CHANGED);
    state.items.delete('acme');
    expect((await refusalOf(service.use('acme', { etag: seen, everywhere: true }, OWNER))).message).toBe(CHANGED);
  });

  test('profiles get the layer and the item file is not written', async () => {
    const { service, state, etag } = world();
    const used = await service.use('acme', { etag: etag(), profiles: ['work', 'work'] }, OWNER);
    expect(used).toEqual({ name: 'acme', everywhere: false, profiles: ['work'], held: [] });
    expect(state.layered).toEqual(['work:mcp/acme']);
    expect(state.writes).toEqual([]);
  });

  test('an unknown profile is refused before any profile is changed', async () => {
    const { service, state, etag } = world();
    const refusal = await refusalOf(service.use('acme', { etag: etag(), profiles: ['work', 'gone'] }, OWNER));
    expect(refusal.code).toBe('mcp_profile_unknown');
    expect(state.layered).toEqual([]);
  });

  test('a profile that refuses says which have it and which do not', async () => {
    const { service, state, etag } = world();
    state.layerFails.set('home', new SessionMcpRefusal(409, 'mcp_profile_refused', 'No.'));
    const refusal = await refusalOf(service.use('acme', { etag: etag(), profiles: ['work', 'home'] }, OWNER));
    expect(refusal.message).toBe('“acme” is on for work, and not for home: No.');
  });

  test('a write that waits for the owner is said, not claimed', async () => {
    const { service, state, etag } = world();
    state.outcome = { kind: 'held', etag: 'e2', id: 'held-1', sentences: ['It waits for you.'] };
    expect(await service.use('acme', { etag: etag(), everywhere: true }, OWNER)).toMatchObject({
      everywhere: false,
      held: ['It waits for you.'],
    });
    state.waiting = ['An earlier change waits.'];
    state.writes.length = 0;
    expect(await service.use('acme', { etag: etag(), everywhere: true }, OWNER)).toMatchObject({
      held: ['An earlier change waits.'],
    });
    expect(state.writes).toEqual([]);
  });

  test.each([
    [
      'with one issue',
      [{ path: 'everywhere', message: 'Must be a boolean.' }],
      'The server was not changed. everywhere: Must be a boolean.',
    ],
    ['with no issues', [], 'The server was not changed.'],
  ] as const)(
    'a refused config write %s leaves the server off and every profile unchanged',
    async (_case, issues, sentence) => {
      const { service, state, etag } = world();
      state.outcome = { kind: 'refused', reason: 'schema', issues };
      const refusal = await refusalOf(service.use('acme', { etag: etag(), everywhere: true }, OWNER));
      expect(refusal.status).toBe(409);
      expect(refusal.code).toBe('mcp_item_refused');
      expect(refusal.message).toBe(sentence);
      expect((await service.list()).servers[0]).toMatchObject({ everywhere: false, profiles: [] });
      expect(state.items.get('acme')).toEqual(ACME);
      expect(state.layered).toEqual([]);
      expect(state.unlayered).toEqual([]);
    },
  );

  test('off takes it out of every profile and clears `everywhere`', async () => {
    const { service, state, etag } = world({
      items: { acme: { ...ACME, everywhere: true } },
      profiles: [profile('work', ['mcp/acme'])],
    });
    const used = await service.use('acme', { etag: etag(), off: true }, OWNER);
    expect(used).toEqual({ name: 'acme', everywhere: false, profiles: [], held: [] });
    expect(state.unlayered).toEqual(['mcp/acme']);
    expect(state.writes).toEqual([{ name: 'acme', patch: { everywhere: undefined }, ifMatch: 'disk-acme' }]);
  });

  test('always loaded writes only `pinned`, and clears it when asked to stop', async () => {
    const { service, state, etag } = world({ items: { acme: { ...ACME, everywhere: true } } });
    expect((await service.list()).servers[0]?.pinned).toBe(false);

    const on = await service.use('acme', { etag: etag(), pinned: true }, OWNER);
    state.items.set('acme', { ...ACME, everywhere: true, pinned: true });
    const off = await service.use('acme', { etag: etag(), pinned: false }, OWNER);

    expect(on).toEqual({ name: 'acme', everywhere: true, profiles: [], held: [] });
    expect(off).toEqual(on);
    expect((await service.list()).servers[0]?.pinned).toBe(true);
    expect(state.writes).toEqual([
      { name: 'acme', patch: { pinned: true }, ifMatch: 'disk-acme' },
      { name: 'acme', patch: { pinned: undefined }, ifMatch: 'disk-acme' },
    ]);
  });

  test('always loaded is refused for an item that changed, and says what a held write waits for', async () => {
    const { service, state, etag } = world();
    const seen = etag();
    state.items.set('acme', { ...ACME, args: ['other'] });
    expect((await refusalOf(service.use('acme', { etag: seen, pinned: true }, OWNER))).message).toBe(CHANGED);

    state.items.set('acme', ACME);
    state.waiting = ['Waiting for the owner.'];
    expect(await service.use('acme', { etag: etag(), pinned: true }, OWNER)).toEqual({
      name: 'acme',
      everywhere: false,
      profiles: [],
      held: ['Waiting for the owner.'],
    });
    expect(state.writes).toEqual([]);
  });

  test('a refused profile change leaves the item as it was', async () => {
    const { service, state, etag } = world({
      items: { acme: { ...ACME, everywhere: true } },
      profiles: [profile('work', ['mcp/acme'])],
    });
    state.unlayerOutcome = { kind: 'refused', code: 'fleet_change_refused', sentence: 'You may not.' };
    const refusal = await refusalOf(service.use('acme', { etag: etag(), off: true }, OWNER));
    expect(refusal.message).toBe('You may not.');
    expect(state.writes).toEqual([]);
  });

  test('asking again for what is already so changes nothing', async () => {
    const { service, state, etag } = world({ items: { acme: { ...ACME, everywhere: true }, web: WEB } });
    await service.use('acme', { etag: etag(), everywhere: true }, OWNER);
    await service.use('web', { etag: etag('web'), off: true }, OWNER);
    expect(state.writes).toEqual([]);
    expect(state.unlayered).toEqual([]);
    const refusal = await refusalOf(service.use('acme', { etag: etag(), profiles: ['work'] }, OWNER));
    expect(refusal.code).toBe('mcp_already_global');
  });

  test('a definition too long to show in full cannot be turned on', async () => {
    const { service, state, etag } = world({
      items: { acme: { command: 'npx', args: Array.from({ length: 300 }, (_, index) => `a${String(index)}`) } },
    });
    expect((await refusalOf(service.use('acme', { etag: etag(), everywhere: true }, OWNER))).code).toBe(
      'mcp_adopt_blocked',
    );
    expect(state.writes).toEqual([]);
  });

  test('a caller whose standing is unknown is refused', async () => {
    const { service, state, etag } = world();
    await refusalOf(service.use('acme', { etag: etag(), everywhere: true }, undefined));
    expect(state.writes).toEqual([]);
  });
});
