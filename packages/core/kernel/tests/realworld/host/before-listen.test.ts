/**
 * CORE-70b, the speed claim: two stand-in 1.2 s `beforeListen` hooks cost about one wait, not two (the deterministic part,
 * that hooks overlap and the listener comes after all of them, is in tests/integration/host/before-listen.test.ts).
 */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';

test('CORE-70b two stand-in 1.2 s beforeListen hooks cost one wait (M: serial 2.49 s, parallel under 1.7 s)', async () => {
  const home = await mkdtemp(`${tmpdir()}/fy-before-listen-speed-`);
  const slow = (id: string) =>
    implementDaemon(definePlugin({ id, title: id, version: '5.0.0', api: 5, core: false, kinds: [] }), {
      build: () => ({
        beforeListen: async () => {
          await new Promise<void>(resolve => setTimeout(resolve, 1_200));
        },
      }),
    });
  const started = performance.now();
  const boot = await bootHost({
    home,
    version: '5.0.0',
    implementations: [slow('terminals'), slow('loops')],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    listen: async () => ({ addresses: [], stop: async () => {} }),
  });
  const tookMs = performance.now() - started;
  try {
    expect(boot.kind).toBe('running');
    expect(tookMs).toBeLessThan(2_300);
  } finally {
    if (boot.kind === 'running') await boot.host.stop();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);
