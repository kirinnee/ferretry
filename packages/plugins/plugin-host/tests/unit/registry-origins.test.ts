import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { PLUGIN_REGISTRY_ORIGINS } from '../../contract/state.ts';
import { StatePluginOrigins } from '../../daemon/adapters/registry-origins.ts';

test('private origin state persists its five facts, removes them and refuses damaged reads or failed writes', async () => {
  let state!: StatePort;
  const manifest = definePlugin({
    id: 'plugin-host',
    title: 'Host',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    data: { state: [PLUGIN_REGISTRY_ORIGINS] },
  });
  const host = await testHost({
    plugins: [
      implementDaemon(manifest, {
        build: ({ kernel }) => {
          state = kernel.state;
          return {};
        },
      }),
    ],
  });
  const origins = new StatePluginOrigins(state);
  expect(await origins.all()).toEqual({});
  const origin = { id: 'standup', publisher: 'Ines', item: 'item', version: 1, digest: `sha256:${'a'.repeat(64)}` };
  await origins.set(origin);
  expect(await new StatePluginOrigins(state).all()).toEqual({ standup: origin });
  await origins.delete('standup');
  await origins.delete('standup');
  expect(await origins.all()).toEqual({});
  const broken = new StatePluginOrigins({
    read: async () => ({ ok: false, error: { sentence: 'damaged' } }),
    update: async () => ({ ok: false, error: { sentence: 'not written' } }),
  } as never);
  await expect(broken.all()).rejects.toThrow('damaged');
  await expect(broken.set(origin)).rejects.toThrow('not written');
  await expect(broken.delete('standup')).rejects.toThrow('not written');
  await host.stop();
});
