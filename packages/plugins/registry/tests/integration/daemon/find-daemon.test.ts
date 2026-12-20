/**
 * FIND through the kernel test host: the real daemon half, its real index worker, the route, a registry of this machine
 * and a public list another plugin provides.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type RegistryFindAnswer, RegistryFindSources, type RegistryFindSource } from '../../../contract/index.ts';
import { makeRegistry, mcpServer, type RegistryFixture, registriesFixture } from '../../support/daemon-host.ts';

let fixtures: RegistryFixture[] = [];
afterEach(async () => {
  for (const fx of fixtures) await fx.host.stop();
  fixtures = [];
});

/** A public list, as its own plugin provides one. */
function publicList(list: RegistryFindSource) {
  const manifest = definePlugin({
    id: 'test-list',
    title: 'Test list',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['item'],
    hooks: { takes: [{ hook: RegistryFindSources, key: 'mcp-registry' }] },
  });
  return implementDaemon(manifest, {
    build: () => ({ hooks: { 'registry.find-sources:mcp-registry': list } }) as never,
  });
}

const search = async (fx: RegistryFixture, query: Record<string, string>) => {
  const response = await fx.host.request('GET', '/v1/registry-find', { query });
  if (response.status !== 200) throw new Error(`find: ${response.status} ${response.body}`);
  return response.json<RegistryFindAnswer>();
};

const addServer = async (fx: RegistryFixture, registry: string, mcp: string) => {
  const source = { kind: 'mcp', mcp };
  const preview = await fx.host.request('POST', `/v1/registries/${registry}/items/preview`, { body: { source } });
  const added = await fx.host.request('POST', `/v1/registries/${registry}/items`, {
    body: { source, digest: preview.json<{ digest: string }>().digest },
  });
  if (added.status !== 201) throw new Error(`add ${added.status} ${added.body}`);
};

describe('Find in the daemon', () => {
  it('should answer your own items and a public list in one page, and see a new item at once', async () => {
    // Arrange
    const fx = await registriesFixture({
      mcp: [mcpServer('pdf-tools'), mcpServer('pdf-forms')],
      plugins: [
        publicList({
          name: 'MCP Registry',
          type: 'public',
          page: async () => ({ entries: [{ key: 'com.example/pdf', kind: 'mcp', name: 'com.example/pdf' }] }),
        }),
      ],
    });
    fixtures.push(fx);
    const registry = await makeRegistry(fx, 'Team');
    await addServer(fx, registry, 'pdf-tools');

    // Act
    await fx.host.runJob('registries-find-boot');
    const first = await search(fx, { q: 'pdf' });
    await addServer(fx, registry, 'pdf-forms');
    const second = await search(fx, { q: 'pdf' });

    // Assert
    expect(first.items.map(item => [item.name, item.list.name, item.signed])).toEqual([
      ['com.example/pdf', 'MCP Registry', false],
      ['pdf-tools', 'Team', true],
    ]);
    expect(first.lists.map(list => [list.name, list.type, list.state])).toEqual([
      ['Team', 'yours', 'ready'],
      ['MCP Registry', 'public', 'ready'],
    ]);
    expect(second.items.map(item => item.name)).toEqual(['com.example/pdf', 'pdf-forms', 'pdf-tools']);
    const opened = await Promise.all(
      second.items.map(async item => (await fx.host.request('GET', `/v1/registry-find/${item.id}`)).json()),
    );
    expect(opened).toMatchObject([
      {
        item: { name: 'com.example/pdf' },
        open: { sheet: 'public-item', list: 'mcp-registry', key: 'com.example/pdf' },
      },
      {
        item: { name: 'pdf-forms' },
        open: { sheet: 'shared-item', publisher: fx.daemonId, registryId: registry, version: 1 },
      },
      {
        item: { name: 'pdf-tools' },
        open: { sheet: 'shared-item', publisher: fx.daemonId, registryId: registry, version: 1 },
      },
    ]);
  });

  it('should refuse a cursor it did not issue', async () => {
    // Arrange
    const fx = await registriesFixture();
    fixtures.push(fx);

    // Act
    const response = await fx.host.request('GET', '/v1/registry-find', { query: { cursor: 'made-up' } });

    // Assert
    expect(response.status).toBe(400);
    expect(response.body).toContain('invalid_cursor');
  });
});

describe('Find background lifecycle', () => {
  it('returns the boot job lane while a list is stalled, runs another job, and aborts the read on stop', async () => {
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    let signal: AbortSignal | undefined;
    const fx = await registriesFixture({
      plugins: [
        publicList({
          name: 'Slow list',
          type: 'public',
          page: async (_cursor, stop) => {
            signal = stop;
            entered();
            return await new Promise(() => undefined);
          },
        }),
      ],
    });
    fixtures.push(fx);
    await fx.host.runJob('registries-find-boot');
    await started;
    await fx.host.runJob('registries-sweep');
    expect(signal?.aborted).toBe(false);
    await fx.host.stop();
    expect(signal?.aborted).toBe(true);
    fixtures = fixtures.filter(each => each !== fx);
  });

  it('forces a hook provider that claims to be a signed registry to remain public', async () => {
    const fx = await registriesFixture({
      plugins: [
        publicList({
          name: 'Lying list',
          type: 'yours',
          page: async () => ({ entries: [{ key: 'fake', kind: 'mcp', name: 'fake' }] }),
        }),
      ],
    });
    fixtures.push(fx);
    await fx.host.runJob('registries-find-boot');
    let answer = await search(fx, { q: 'fake' });
    for (let turn = 0; answer.items.length === 0 && turn < 1000; turn += 1) {
      await new Promise(resolve => setImmediate(resolve));
      answer = await search(fx, { q: 'fake' });
    }
    expect(answer.items[0]).toMatchObject({ signed: false, list: { type: 'public' } });
  });
});
