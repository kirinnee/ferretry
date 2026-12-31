import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { PUBLIC_WEB_PLUGINS, type PublicWebPort } from '../../../contract/ports/public-web.ts';
import type { Manifest } from '../../../manifest/types.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { publicWebFor } from '../../../host/public-web/index.ts';
import { testHost } from '../../../testing/index.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';

const limits = { maxBytes: 1024, maxHeaderBytes: 1024, timeoutMs: 100 };
const manifest = (id: string, permission: boolean): Manifest => ({
  id,
  title: id,
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  ...(permission ? { permissions: { publicWeb: true } } : {}),
});

test('the public-web security allowlist and the shipped declaration are Registry and Loops only', async () => {
  const { loaded, failures } = await loadManifests(loadWorkspace(resolve(import.meta.dir, '../../../../../..')));
  expect(failures).toEqual([]);
  const takers = loaded
    .filter(({ manifest: m }) => (m as Manifest).permissions?.publicWeb)
    .map(({ manifest: m }) => m.id);
  expect(PUBLIC_WEB_PLUGINS).toEqual(['registry', 'loops']);
  expect(takers.toSorted()).toEqual(['loops', 'registry']);
});

test('both the declaration and fixed security allowlist are required before a fake/adapter can be reached', async () => {
  let calls = 0;
  const fake: PublicWebPort = {
    get: async () => {
      calls++;
      throw new Error('unused');
    },
  };
  for (const candidate of [manifest('registry', false), manifest('intruder', true), manifest('catalogs', true)])
    await expect(publicWebFor(candidate, fake).get('https://example.com/', limits)).rejects.toThrow(/not permitted/);
  expect(calls).toBe(0);
  await expect(publicWebFor(manifest('registry', true)).get('https://example.com/', limits)).rejects.toThrow(
    /no publicWeb adapter/,
  );
});

test('testHost delivers the same guarded port and never silently uses a real network adapter', async () => {
  for (const allowed of [false, true]) {
    let port: PublicWebPort | undefined;
    const plugin = implementDaemon(definePlugin(manifest('registry', allowed)), {
      build: ctx => {
        port = ctx.kernel.publicWeb;
        return {};
      },
    });
    let reached = 0;
    const expected = { url: 'https://example.com/', status: 200, headers: {}, body: new Uint8Array() };
    const host = await testHost({
      plugins: [plugin],
      publicWeb: {
        get: async () => {
          reached++;
          return expected;
        },
      },
    });
    try {
      if (allowed) expect(await port?.get('https://example.com/', limits)).toBe(expected);
      else await expect(port?.get('https://example.com/', limits)).rejects.toThrow(/not permitted/);
      expect(reached).toBe(allowed ? 1 : 0);
    } finally {
      await host.stop();
    }
  }
});
