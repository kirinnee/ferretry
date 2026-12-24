import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { PLUGIN_HOLDS } from '../../contract/state.ts';
import { StatePluginHolds } from '../../daemon/adapters/holds.ts';

test('held plugins persist with their reason, are released, and a damaged or unwritable record is an error, never "none held"', async () => {
  let state!: StatePort;
  const manifest = definePlugin({
    id: 'plugin-host',
    title: 'Host',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    data: { state: [PLUGIN_HOLDS] },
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
  const holds = new StatePluginHolds(state);
  expect(await holds.all()).toEqual({});
  await holds.set('standup', 'Withdrawn by its publisher');
  await holds.set('notes', 'You blocked plugins from studio-box');
  expect(await new StatePluginHolds(state).all()).toEqual({
    standup: 'Withdrawn by its publisher',
    notes: 'You blocked plugins from studio-box',
  });
  await holds.delete('standup');
  await holds.delete('standup');
  expect(await holds.all()).toEqual({ notes: 'You blocked plugins from studio-box' });
  const broken = new StatePluginHolds({
    read: async () => ({ ok: false, error: { sentence: 'damaged' } }),
    update: async () => ({ ok: false, error: { sentence: 'not written' } }),
  } as never);
  await expect(broken.all()).rejects.toThrow('damaged');
  await expect(broken.set('standup', 'x')).rejects.toThrow('not written');
  await expect(broken.delete('standup')).rejects.toThrow('not written');
  await host.stop();
});
