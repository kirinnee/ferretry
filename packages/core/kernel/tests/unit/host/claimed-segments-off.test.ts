import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { definePlugin, implementDaemon, route } from '../../../manifest/index.ts';
import { bootHost, type HostOptions, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { fixedClock } from '../../../testing/clock.ts';

const plugin = (id: string, routes: readonly string[] = []) =>
  definePlugin({
    id,
    title: id,
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    ...(routes.length === 0
      ? {}
      : {
          actions: {
            routes: routes.map(key =>
              route(key, { minimum: 'none', caller: 'any', audit: { skip: 'fixture' }, guard: { none: 'fixture' } }),
            ),
          },
        }),
  });

const widgets = plugin('widgets', ['GET /v1/widgets/list']);
const watcher = plugin('watcher');

test('the first segments a route table claims include the routes of a plugin that is switched OFF, so an added plugin can never take one', async () => {
  const root = await mkdtemp(`${tmpdir()}/claimed-off-`);
  const home = `${root}/home`;
  const running: RunningHost[] = [];
  try {
    const boot = async (widgetsOn: boolean) => {
      let claimed: (() => readonly string[]) | undefined;
      const adapters: HostOptions['adapters'] = {
        ...realAdapters(home, () => {}, { binary: 'fy' }),
        clock: fixedClock(),
        homeLock: async () => ({ release: async () => {} }),
      };
      const outcome = await bootHost({
        home,
        version: '5.0.0',
        adapters,
        enabled: id => widgetsOn || id !== 'widgets',
        implementations: [
          implementDaemon(widgets, {
            build: () => ({ routes: { 'GET /v1/widgets/list': async () => ({ status: 200 }) } as never }),
          }),
          implementDaemon(watcher, {
            build: ({ kernel }) => {
              claimed = () => kernel.plugins.claimedSegments();
              return {};
            },
          }),
        ],
      });
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      running.push(outcome.host);
      return { host: outcome.host, claimed: claimed as () => readonly string[] };
    };
    const on = await boot(true);
    expect(on.claimed()).toContain('widgets');
    await on.host.stop();
    const off = await boot(false);
    expect(off.host.plugins.get('widgets')?.status).toBe('off');
    // Turning the plugin off must not free its name: turning it back on would put two owners on `/v1/widgets/…`.
    expect(off.claimed()).toContain('widgets');
  } finally {
    for (const host of running) await host.stop();
    await rm(root, { recursive: true, force: true });
  }
});
