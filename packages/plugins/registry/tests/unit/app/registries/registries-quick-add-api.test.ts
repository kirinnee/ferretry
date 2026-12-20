import { describe, expect, it } from 'bun:test';
import {
  addExistingItem,
  type RegistryClient,
  getSharedItem,
  listSharedItems,
  makeDefault,
  makeVersionCurrent,
  ALL_REGISTRY_FEATURES,
  quickAdd,
  readRegistryFeatures,
  readItemChanges,
  setVersionRetired,
  undoQuickAdd,
} from '../../../../app/features/registries/registries-api.ts';
import {
  addedAnswer,
  registryChanges,
  REGISTRY,
  DIGEST,
  ITEM,
  ownedRegistry,
  sharedItem,
  TOKEN,
} from '../support/registry-views.ts';

interface Call {
  readonly path: string;
  readonly init: RequestInit | undefined;
}

function recorder(answer: unknown): { client: RegistryClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: async (path: string, schema: { parse: (value: unknown) => unknown }, init?: RequestInit) => {
      calls.push({ path, init });
      return schema.parse(answer);
    },
  } as unknown as RegistryClient;
  return { client, calls };
}

const bodyOf = (call: Call | undefined): unknown => JSON.parse(String(call?.init?.body));

describe('the owner calls for the item table and one-tap Add', () => {
  it('reads the shared items', async () => {
    const { client, calls } = recorder({ publisher: `fy_daemon_${'q3Xk'.repeat(10)}Xkq`, items: [sharedItem()] });
    const list = await listSharedItems(client);
    expect(calls[0]?.path).toBe('/v1/registry-items');
    expect(list.items[0]?.itemId).toBe(ITEM);
  });

  it('makes a registry the default with a PATCH of role only', async () => {
    const { client, calls } = recorder(ownedRegistry({ role: 'default' }));
    await makeDefault(client, REGISTRY);
    expect(calls[0]?.path).toBe(`/v1/registries/${REGISTRY}`);
    expect(calls[0]?.init?.method).toBe('PATCH');
    expect(bodyOf(calls[0])).toEqual({ role: 'default' });
  });

  it('sends a source, or an item id, to quick-add', async () => {
    const { client, calls } = recorder(addedAnswer());
    const answer = await quickAdd(client, { source: { kind: 'skill', skill: '/x/SKILL.md' } });
    expect(answer.outcome).toBe('added');
    expect(calls[0]?.path).toBe('/v1/registry-items/quick-add');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(bodyOf(calls[0])).toEqual({ source: { kind: 'skill', skill: '/x/SKILL.md' } });
    await quickAdd(client, { itemId: ITEM });
    expect(bodyOf(calls[1])).toEqual({ itemId: ITEM });
  });

  it('undoes with the token the add answered', async () => {
    const { client, calls } = recorder({
      registryId: REGISTRY,
      itemId: ITEM,
      mode: 'retracted',
      revision: 5,
      itemRemoved: false,
    });
    const undone = await undoQuickAdd(client, TOKEN);
    expect(undone.mode).toBe('retracted');
    expect(calls[0]?.path).toBe('/v1/registry-items/quick-add/undo');
    expect(bodyOf(calls[0])).toEqual({ token: TOKEN });
  });

  it('adds an existing item by id and the version that was reviewed', async () => {
    const { client, calls } = recorder({
      registryId: REGISTRY,
      itemId: ITEM,
      itemVersion: 2,
      digest: DIGEST,
      revision: 5,
      item: ownedRegistry().items[0],
    });
    await addExistingItem(client, REGISTRY, ITEM, 2);
    expect(calls[0]?.path).toBe(`/v1/registries/${REGISTRY}/items`);
    expect(bodyOf(calls[0])).toEqual({ itemId: ITEM, version: 2 });
  });
});

describe('readRegistryFeatures', () => {
  it('offers every feature: one build serves every registry route, so nothing is negotiated', async () => {
    const client = recorder(undefined).client;
    expect(await readRegistryFeatures(client)).toEqual(ALL_REGISTRY_FEATURES);
  });
});

describe('the owner calls for versions', () => {
  it('reads one item, and what changed between two of its versions', async () => {
    const one = recorder(sharedItem());
    expect((await getSharedItem(one.client, ITEM)).itemId).toBe(ITEM);
    expect(one.calls[0]?.path).toBe(`/v1/registry-items/${ITEM}`);
    const diff = recorder(registryChanges());
    const changes = await readItemChanges(diff.client, ITEM, 1, 2);
    expect(diff.calls[0]?.path).toBe(`/v1/registry-items/${ITEM}/changes?from=1&to=2`);
    expect(changes.unchanged).toBe(3);
  });

  it('makes a version current only from the one the person saw', async () => {
    const { client, calls } = recorder({
      itemId: ITEM,
      itemVersion: 1,
      current: 1,
      registries: [],
      item: sharedItem(),
    });
    await makeVersionCurrent(client, ITEM, 1, 2);
    expect(calls[0]?.path).toBe(`/v1/registry-items/${ITEM}/current`);
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(bodyOf(calls[0])).toEqual({ version: 1, from: 2 });
  });

  it('retires and brings back with a PATCH of retired only', async () => {
    const { client, calls } = recorder({ itemId: ITEM, version: 1, changed: true, registries: [] });
    await setVersionRetired(client, ITEM, 1, true);
    await setVersionRetired(client, ITEM, 1, false);
    expect(calls[0]?.path).toBe(`/v1/registry-items/${ITEM}/versions/1`);
    expect(calls[0]?.init?.method).toBe('PATCH');
    expect(bodyOf(calls[0])).toEqual({ retired: true });
    expect(bodyOf(calls[1])).toEqual({ retired: false });
  });
});
