/**
 * The held-plugins record against the kernel's REAL state port: what is parked survives a new reader, a release is
 * idempotent, and a record that cannot be read or written is an error rather than "none held". The same adapter is
 * judged per integration group, so its every line is exercised here, in the group that owns Plugin Host's int tests.
 */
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
  try {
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

    const refusing = new StatePluginHolds({
      read: async () => ({ ok: false, error: { sentence: 'damaged' } }),
      update: async () => ({ ok: false, error: { sentence: 'not written' } }),
    } as never);
    await expect(refusing.all()).rejects.toThrow('Plugin holds could not be read: damaged');
    await expect(refusing.set('standup', 'x')).rejects.toThrow('Plugin holds could not be written: not written');
    await expect(refusing.delete('standup')).rejects.toThrow('Plugin holds could not be removed: not written');

    const empty = new StatePluginHolds({
      read: async () => ({ ok: true, value: undefined }),
      update: async (_name: unknown, change: (current: undefined) => unknown) => {
        change(undefined);
        return { ok: true, value: undefined };
      },
    } as never);
    expect(await empty.all()).toEqual({});
    await empty.delete('standup');
  } finally {
    await host.stop();
  }
});
