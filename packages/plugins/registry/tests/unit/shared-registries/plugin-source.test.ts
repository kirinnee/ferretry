import { expect, test } from 'bun:test';
import type { RegistryPartProvider } from '../../../contract/items/parts.ts';
import { RegistryItemSourceSchema } from '../../../contract/wire/index.ts';
import { checkPluginSource, readPluginSource } from '../../../daemon/lib/shared-registries/plugin-source.ts';
import { crypto } from './support.ts';
import { rig } from './support.ts';

function sourceProvider() {
  let text = 'export default {};\n';
  const provider: RegistryPartProvider = {
    kind: 'plugin',
    source: async name => ({
      part: {
        id: 'plugin',
        kind: 'plugin',
        name,
        payload: { id: name, files: [{ path: 'daemon/index.ts', encoding: 'text', size: text.length, content: text }] },
      },
      summary: 'An approved plugin',
      publishedAt: '2026-12-17T08:00:00.000Z',
      review: [{ label: 'daemon/index.ts', text, document: true }],
      warnings: [],
      problems: [],
    }),
    check: async part => {
      if (part.kind !== 'plugin') throw new Error('not plugin');
    },
    prepare: async () => {
      throw new Error('Publication never prepares an install');
    },
    prepareRemove: async () => {
      throw new Error('Publication never removes an install');
    },
  };
  return {
    provider,
    edit: () => {
      text = 'export default { changed: true };\n';
    },
  };
}

test('provider refusal, identity and payload facts are checked before any plugin publication', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const deps = {
    parts: () => source.provider,
    crypto,
    identity: { identity: async () => subject.identity, publisherName: () => 'Demo' },
  };
  await expect(readPluginSource({ ...deps, parts: undefined }, 'standup')).rejects.toThrow('Turn on Plugin Host');
  const original = await source.provider.source!('standup');
  source.provider.source = async () => {
    throw 'named refusal';
  };
  await expect(readPluginSource(deps, 'standup')).rejects.toThrow('approved source is unavailable');
  source.provider.source = async () => ({ ...original, part: { ...original.part, name: 'another' } });
  await expect(readPluginSource(deps, 'standup')).rejects.toThrow('another source');
  source.provider.source = async () => original;
  await expect(
    readPluginSource({ ...deps, identity: { ...deps.identity, identity: async () => undefined } }, 'standup'),
  ).rejects.toThrow('no publishing identity');
  source.provider.source = async () => ({ ...original, summary: ['ghp', 'FAKE'.repeat(12)].join('_') });
  await expect(readPluginSource(deps, 'standup')).rejects.toThrow('remove credentials');
  source.provider.source = async () => ({
    ...original,
    part: { ...original.part, payload: { filename: ['ghp', 'FAKE'.repeat(12)].join('_') } },
  });
  await expect(readPluginSource(deps, 'standup')).rejects.toThrow('remove credentials');
  source.provider.source = async () => original;
  const registry = await subject.service.create({ name: 'Team' });
  const preview = await subject.service.previewItem(registry.id, { source: { kind: 'plugin', plugin: 'standup' } });
  await subject.service.addItem(
    registry.id,
    { source: { kind: 'plugin', plugin: 'standup' }, digest: preview.digest },
    () => {},
  );
  const file = await subject.service.exportRegistry(registry.id, {}, () => {});
  const item = file.items[0];
  if (item?.kind !== 'plugin') throw new Error('expected plugin');
  const pkg = item.package;
  await expect(checkPluginSource({ ...pkg, parts: [] }, deps.parts)).rejects.toThrow('one plugin part');
  for (const error of [new Error('named check refusal'), 'unavailable']) {
    source.provider.check = async () => {
      throw error;
    };
    await expect(checkPluginSource(pkg, deps.parts)).rejects.toThrow(
      error instanceof Error ? error.message : 'cannot be installed',
    );
  }
});

test('plugin publication refuses without a fresh owner authorization before writing', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const request = { source: { kind: 'plugin' as const, plugin: 'standup' } };
  const preview = await subject.service.previewItem(registry.id, request);
  await expect(subject.service.addItem(registry.id, { ...request, digest: preview.digest })).rejects.toThrow(
    'fresh passkey',
  );
  expect((await subject.service.list()).registries[0]?.items).toEqual([]);
});

test('the held code review binds its operation and digest, survives a proof retry, expires, and is spent after success', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const other = await subject.service.create({ name: 'Other' });
  const input = { source: { kind: 'plugin' as const, plugin: 'standup' } };
  let preview = await subject.service.previewItem(registry.id, input);
  const held: `pcp_${string}`[] = [];
  const wait = (id: `pcp_${string}`) => {
    held.push(id);
    throw new Error('waiting for proof');
  };
  const attempt = async (registryId = registry.id) => {
    await expect(subject.service.addItem(registryId, { ...input, digest: preview.digest }, wait)).rejects.toThrow(
      'waiting for proof',
    );
  };
  await attempt();
  await attempt();
  expect(held[0]).toMatch(/^pcp_[0-9a-f]{24}$/u);
  expect(held[1]).toBe(held[0]);
  await attempt(other.id);
  expect(held[2]).not.toBe(held[0]);
  subject.clock.ms += 120_000;
  await attempt();
  expect(held[3]).not.toBe(held[0]);
  source.edit();
  preview = await subject.service.previewItem(registry.id, input);
  await attempt();
  expect(held[4]).not.toBe(held[3]);
  await subject.service.addItem(registry.id, { ...input, digest: preview.digest }, id => expect(id).toBe(held[4]!));
  // Even an unchanged publication needs another ceremony after a successful action spent the held review.
  await attempt();
  expect(held[5]).not.toBe(held[4]);
});

test('a partial export signs only the chosen plugin entries and authorizes only that exact selection', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const ids: string[] = [];
  for (const plugin of ['standup', 'greeting']) {
    const input = { source: { kind: 'plugin' as const, plugin } };
    const preview = await subject.service.previewItem(registry.id, input);
    ids.push((await subject.service.addItem(registry.id, { ...input, digest: preview.digest }, () => {})).itemId);
  }
  const selected = await subject.service.exportRegistry(registry.id, { itemIds: [ids[0]!] }, () => {});
  expect(selected.items.map(item => item.itemId)).toEqual([ids[0]!]);
  expect(selected.signedManifest.manifest.items.map(item => item.itemId)).toEqual([ids[0]!]);
  expect(selected.signedManifest.manifest.withdrawn).toEqual([]);
  expect(JSON.stringify(selected)).not.toContain(ids[1]!);
  await subject.service.withdraw(registry.id, ids[1]!);
  const full = await subject.service.exportRegistry(registry.id, {}, () => {});
  expect(full.signedManifest.manifest.withdrawn.map(item => item.itemId)).toEqual([ids[1]!]);
  const partial = await subject.service.exportRegistry(registry.id, { itemIds: [ids[0]!] }, () => {});
  expect(partial.signedManifest.manifest.withdrawn).toEqual([]);
});

test('export proof covers every selected non-plugin item and the full-versus-partial mode', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const input = { source: { kind: 'plugin' as const, plugin: 'standup' } };
  const preview = await subject.service.previewItem(registry.id, input);
  const plugin = await subject.service.addItem(registry.id, { ...input, digest: preview.digest }, () => {});
  const mcpInput = { source: { kind: 'mcp' as const, mcp: 'files' } };
  const mcpPreview = await subject.service.previewItem(registry.id, mcpInput);
  const mcp = await subject.service.addItem(registry.id, { ...mcpInput, digest: mcpPreview.digest });
  const held: `pcp_${string}`[] = [];
  const wait = (id: `pcp_${string}`) => {
    held.push(id);
    throw new Error('waiting');
  };
  for (const request of [{ itemIds: [plugin.itemId] }, { itemIds: [plugin.itemId, mcp.itemId] }, {}])
    await expect(subject.service.exportRegistry(registry.id, request, wait)).rejects.toThrow('waiting');
  expect(new Set(held).size).toBe(3);
  await expect(
    subject.service.exportRegistry(registry.id, { itemIds: [plugin.itemId, mcp.itemId] }, id => {
      if (id !== held[0]) throw new Error('another preview');
    }),
  ).rejects.toThrow('another preview');
});

test('unanswered code reviews are bounded and evict the oldest preview', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const held: `pcp_${string}`[] = [];
  const attempt = async (plugin: string) => {
    const input = { source: { kind: 'plugin' as const, plugin } };
    const preview = await subject.service.previewItem(registry.id, input);
    await expect(
      subject.service.addItem(registry.id, { ...input, digest: preview.digest }, id => {
        held.push(id);
        throw new Error('waiting');
      }),
    ).rejects.toThrow('waiting');
  };
  for (let i = 0; i < 129; i++) await attempt(`plug${i}`);
  await attempt('plug0');
  expect(held.at(-1)).not.toBe(held[0]);
});

test('a tool source cannot hide plugin bytes behind the ordinary tool publication path', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const part = (await source.provider.source!('standup')).part;
  const input = RegistryItemSourceSchema.parse({
    kind: 'tool',
    name: 'greeting-tool',
    package: {
      source: {
        type: 'public',
        url: 'https://example.invalid/tool',
        namespace: 'example/tool',
        revision: '1',
        signedByPerson: false,
      },
      pin: { digest: `sha256:${'a'.repeat(64)}`, size: 10, publishedAt: '2026-12-17T08:00:00.000Z' },
      license: 'MIT',
      parts: [part],
    },
  });
  const request = { source: input, summary: 'A greeting tool' };
  await expect(subject.service.previewItem(registry.id, request)).rejects.toThrow('one tool part');
  expect((await subject.service.list()).registries[0]?.items).toEqual([]);
});

test('an approved plugin publishes and exports through the existing signed registry, updates the same name, and freezes no mutable source', async () => {
  const source = sourceProvider();
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  const request = { source: { kind: 'plugin' as const, plugin: 'standup' } };
  const first = await subject.service.previewItem(registry.id, request);
  expect(first.kind).toBe('plugin');
  expect(first.review.find(entry => entry.label === 'daemon/index.ts')?.text).toBe('export default {};\n');
  const proof = (id: string, digest: string) => {
    expect(id.length).toBeGreaterThan(0);
    expect(digest).toMatch(/^sha256:/u);
  };
  const item = await subject.service.addItem(registry.id, { ...request, digest: first.digest }, proof);
  await expect(subject.service.exportRegistry(registry.id, {})).rejects.toThrow('fresh passkey');
  const one = await subject.service.exportRegistry(registry.id, {}, proof);
  expect(one.items[0]?.kind).toBe('plugin');
  if (one.items[0]?.kind !== 'plugin') throw new Error('expected plugin');
  expect(one.items[0].package.source).toMatchObject({ registryId: registry.id, itemId: item.itemId, version: 1 });
  const unchanged = await subject.service.previewItem(registry.id, request);
  expect(unchanged.sameAsCurrent).toBe(true);
  expect(
    (await subject.service.addItem(registry.id, { ...request, digest: unchanged.digest }, proof)).itemVersion,
  ).toBe(1);
  source.edit();
  const next = await subject.service.previewItem(registry.id, request);
  expect(next.version).toBe(2);
  expect(next.updateNotice).toContain('version 2');
  expect(next.changes?.entries.length).toBeGreaterThan(0);
  await subject.service.addItem(registry.id, { ...request, digest: next.digest }, proof);
  const exported = await subject.service.exportRegistry(registry.id, {}, proof);
  expect(exported.items[0]?.itemVersion).toBe(2);
  expect(JSON.stringify(one)).not.toContain('changed: true');
  expect(JSON.stringify(await subject.service.list())).not.toContain('export default');
  await expect(subject.service.linkSubject({ itemId: item.itemId, version: 2 })).rejects.toThrow(
    'signed registry file',
  );
});

test('a new approval between review and publish invalidates the review, and a missing provider refuses exports', async () => {
  const source = sourceProvider();
  let on = true;
  const subject = await rig({ parts: () => (on ? source.provider : undefined) });
  const registry = await subject.service.create({ name: 'Team' });
  const request = { source: { kind: 'plugin' as const, plugin: 'standup' } };
  const before = await subject.service.previewItem(registry.id, request);
  source.edit();
  await expect(subject.service.addItem(registry.id, { ...request, digest: before.digest })).rejects.toThrow(
    'changed since you previewed',
  );
  const current = await subject.service.previewItem(registry.id, request);
  await subject.service.addItem(registry.id, { ...request, digest: current.digest }, () => {});
  on = false;
  await expect(subject.service.exportRegistry(registry.id, {}, () => {})).rejects.toThrow('Plugin Host');
});

test('the owning provider’s named refusal crosses the publisher boundary as source_refused', async () => {
  const source = sourceProvider();
  source.provider.source = async () => {
    throw new Error('standup: Approve your changes first.');
  };
  const subject = await rig({ parts: () => source.provider });
  const registry = await subject.service.create({ name: 'Team' });
  await expect(
    subject.service.previewItem(registry.id, { source: { kind: 'plugin', plugin: 'standup' } }),
  ).rejects.toMatchObject({ refusal: 'source_refused', message: 'standup: Approve your changes first.' });
});
