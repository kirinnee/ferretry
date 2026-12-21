/** The daemon half on the kernel test host: the switch, who may flip it, and the list a stand-in Find reads. */
import { afterEach, describe, expect, test } from 'bun:test';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import { RegistryFindSources, type RegistryFindEntry } from '@ferretry/plugin-registry/contract';
import {
  MCP_REGISTRY_HOST,
  MCP_REGISTRY_LIST_ID,
  McpRegistryCacheHeadFile,
  McpRegistrySwitch,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { answer, server } from './support.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

/** Find, as far as this plugin can see it: it offers the hook and reads the lists once when its job runs. */
function standInFind(seen: {
  lists: Array<{ id: string; active: boolean; name: string; entries: RegistryFindEntry[] }>;
}) {
  const manifest = definePlugin({
    id: 'stand-in-find',
    title: 'Stand-in Find',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['item'],
    hooks: { offers: [{ hook: RegistryFindSources }] },
  });
  return implementDaemon(manifest, {
    build: ctx => {
      ctx.kernel.jobs.add({
        id: 'read-lists',
        schedule: { onceAfterStart: true },
        run: async () => {
          seen.lists = [];
          for (const [id, list] of ctx.hooks.providers(RegistryFindSources)) {
            const active = (list as { active?: () => boolean }).active?.() ?? true;
            const page = await list.page(undefined, new AbortController().signal).catch(() => ({ entries: [] }));
            seen.lists.push({ id, active, name: list.name, entries: [...page.entries] });
          }
        },
      });
      return {};
    },
  });
}

async function host(options: { standing?: () => CallStanding; fetched?: string[] } = {}) {
  const seen = { lists: [] as Array<{ id: string; active: boolean; name: string; entries: RegistryFindEntry[] }> };
  const built = await testHost({
    plugins: [standInFind(seen), daemon],
    gate: new StandInAdmission(() => (options.standing ?? ownerStanding)()),
    fetch: url => {
      options.fetched?.push(url.toString());
      return answer([server('com.example/pdf', '2.1.0')]);
    },
  });
  hosts.push(built);
  return { host: built, seen };
}

describe('the MCP Registry plugin on the test host', () => {
  test('is off until added: not read, and the switch says so', async () => {
    // Arrange
    const fetched: string[] = [];
    const { host: h, seen } = await host({ fetched });

    // Act
    const state = (await h.request('GET', '/v1/registry-mcp')).json();
    await h.runJob('read-lists');

    // Assert
    expect(state).toEqual({ added: false, state: 'off', rows: 0 });
    expect(seen.lists.map(list => [list.id, list.name, list.active, list.entries.length])).toEqual([
      [MCP_REGISTRY_LIST_ID, 'MCP Registry', false, 0],
    ]);
    expect(fetched).toEqual([]);
  });

  test('is read from its one host once the owner adds it, and the switch is kept in its own state file', async () => {
    // Arrange
    const fetched: string[] = [];
    const { host: h, seen } = await host({ fetched });

    // Act
    const put = await h.request('PUT', '/v1/registry-mcp/added', { body: { added: true } });
    await h.runJob('read-lists');

    // Assert
    expect([put.status, put.json()]).toEqual([200, { added: true, state: 'reading', rows: 0 }]);
    expect(seen.lists[0]).toMatchObject({ active: true });
    expect(seen.lists[0]?.entries).toEqual([
      {
        key: 'com.example/pdf',
        kind: 'mcp',
        name: 'com.example/pdf',
        summary: 'About com.example/pdf',
        version: '2.1.0',
      },
    ]);
    expect(new URL(fetched[0] ?? '').host).toBe(MCP_REGISTRY_HOST);
    const files = h.state('registry-mcp').files;
    expect(JSON.parse(files.get(McpRegistrySwitch.path) ?? 'null')).toMatchObject({ format: 1, added: true });
    expect(JSON.parse(files.get(McpRegistryCacheHeadFile.path) ?? 'null')).toMatchObject({
      parts: [{ name: expect.any(String), rows: 1 }],
    });
    const parts = [...files.keys()].filter(path => path.startsWith('cache/'));
    expect(parts).toHaveLength(1);
    expect(JSON.parse(files.get(parts[0] ?? '') ?? 'null')).toMatchObject({
      rows: [['com.example/pdf', expect.any(String), '2.1.0']],
    });
  });

  test('takes the switch back, and a restart remembers it', async () => {
    // Arrange
    const { host: h } = await host();
    await h.request('PUT', '/v1/registry-mcp/added', { body: { added: true } });

    // Act
    const restarted = await h.restart();
    hosts.push(restarted);
    const remembered = (await restarted.request('GET', '/v1/registry-mcp')).json();
    await restarted.request('PUT', '/v1/registry-mcp/added', { body: { added: false } });

    // Assert
    expect(remembered).toMatchObject({ added: true });
    expect((await restarted.request('GET', '/v1/registry-mcp')).json()).toEqual({
      added: false,
      state: 'off',
      rows: 0,
    });
  });

  test('says how far a read is, and taking it away forgets the rows and deletes the cache file at once', async () => {
    // Arrange
    const { host: h, seen } = await host();
    await h.request('PUT', '/v1/registry-mcp/added', { body: { added: true } });
    await h.runJob('read-lists');
    const on = (await h.request('GET', '/v1/registry-mcp')).json<{ state: string; rows: number; readAt?: string }>();
    const files = h.state('registry-mcp').files;
    const kept = files.has(McpRegistryCacheHeadFile.path);

    // Act
    const off = await h.request('PUT', '/v1/registry-mcp/added', { body: { added: false } });

    // Assert
    expect([on.state, on.rows, typeof on.readAt, kept]).toEqual(['on', 1, 'string', true]);
    expect(off.json()).toEqual({ added: false, state: 'off', rows: 0 });
    expect(files.has(McpRegistryCacheHeadFile.path)).toBe(false);
    expect([...files.keys()].filter(path => path.startsWith('cache/'))).toEqual([]);
    expect(seen.lists[0]?.active).toBe(true);
    await h.runJob('read-lists');
    expect(seen.lists[0]?.active).toBe(false);
  });

  test('a ferret cannot add it, and a body that is not the switch is refused', async () => {
    // Arrange
    let who: CallStanding = ferretStanding('lead' as never);
    const { host: h } = await host({ standing: () => who });

    // Act
    const ferret = await h.request('PUT', '/v1/registry-mcp/added', { body: { added: true } });
    who = deviceStanding('phone');
    const bad = await h.request('PUT', '/v1/registry-mcp/added', { body: { added: 'yes' } });

    // Assert
    expect([ferret.status, ferret.json<{ code: string }>().code]).toEqual([403, 'owner_only']);
    expect(bad.status).toBe(400);
  });
});

describe('what the MCP Registry offers, asked before it is added', () => {
  test('a person reads one page of its servers while it is off, and nothing is kept', async () => {
    // Arrange
    const fetched: string[] = [];
    const { host: h } = await host({ fetched });

    // Act
    const offers = await h.request('POST', '/v1/registry-mcp/offers', { body: {} });

    // Assert
    expect(offers.status).toBe(200);
    expect(offers.json()).toEqual({
      state: 'read',
      offers: [{ name: 'com.example/pdf', version: '2.1.0' }],
      more: false,
    });
    expect(fetched).toHaveLength(1);
    expect(new URL(fetched[0] ?? '').host).toBe(MCP_REGISTRY_HOST);
    expect((await h.request('GET', '/v1/registry-mcp')).json()).toEqual({ added: false, state: 'off', rows: 0 });
    expect([...h.state('registry-mcp').files.keys()]).toEqual([]);
  });

  test('a ferret cannot ask, because it reaches an outside host', async () => {
    const { host: h } = await host({ standing: () => ferretStanding('lead' as never) });
    const refused = await h.request('POST', '/v1/registry-mcp/offers', { body: {} });
    expect([refused.status, refused.json<{ code: string }>().code]).toEqual([403, 'owner_only']);
  });
});
