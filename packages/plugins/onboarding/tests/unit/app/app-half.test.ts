import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';

describe('the onboarding app half', () => {
  it('declares exactly the manifest screens: the per-machine flow and the old steps address, and none daemon-less', () => {
    const client: PluginClient = { call: async () => undefined as never, subscribe: () => () => {} };
    const half = app.build?.({ manifest: app.manifest, client });
    expect(Object.keys(half?.screens ?? {}).sort()).toEqual(['flow', 'setup', 'steps']);
    // The first run is Access's `/pair`: Onboarding keeps no daemon-less screen and provides none to the shell.
    expect(app.manifest.ui?.screens?.filter(screen => screen.daemonless === true)).toEqual([]);
    expect((app as unknown as { shell: { daemonless?: unknown } }).shell.daemonless).toBeUndefined();
  });
});
