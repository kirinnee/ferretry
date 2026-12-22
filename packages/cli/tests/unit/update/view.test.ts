import { expect, test } from 'bun:test';
import { registry as compiledRegistry } from '../../../src/generated/commands.ts';
import { type DaemonTransport, InventoryCache } from '../../../src/lib/client.ts';
import { runFy } from '../../../src/lib/run.ts';
import { entry, fakeWorld, inventoryOf, registryOf } from '../fakes.ts';
import { holdTimers } from '../hand-timers.ts';

test.each(['inventory', 'view'] as const)('update view fails open when %s stalls', async stage => {
  const updates = compiledRegistry.plugins.find(plugin => plugin.id === 'updates');
  if (updates === undefined) throw new Error('Updates must be in the generated registry');
  const registry = registryOf(
    entry(await updates.manifest(), 'updates-hash', async () => {
      throw new Error('the shell must not load the plugin half');
    }),
  );
  const inventory = inventoryOf({ id: 'updates', contract: 'updates-hash' });
  const f = fakeWorld({ registry });
  let sent = 0;
  const transport: DaemonTransport = {
    send: async () => {
      sent++;
      return await new Promise(() => {});
    },
  };
  const world = {
    ...f.world,
    connect: async () => {
      const connection = await f.world.connect({ asOwner: false });
      return {
        ...connection,
        transport,
        inventory: new InventoryCache(async () => {
          if (stage === 'inventory') return await new Promise(() => {});
          // The view must get only the time left after the inventory, not a fresh 3 s.
          await new Promise<void>(resolve => setTimeout(resolve, 1_600));
          return inventory;
        }),
      };
    },
    update: async (_options: unknown, view: { view(): Promise<unknown> }) => {
      const began = timers.elapsed();
      expect(await view.view()).toBeUndefined();
      // One 3 s budget for the inventory and the view together (the hand-run clock moves in steps of 100 ms).
      expect(timers.elapsed() - began).toBeLessThanOrEqual(3_100);
      return 0;
    },
  };
  // The 3 s budget and the 1.6 s inventory run out on a hand-run clock: nothing really waits.
  const timers = holdTimers();
  try {
    expect(await timers.runUntilSettled(runFy(['update', '--yes', '--when-idle'], world))).toBe(0);
  } finally {
    timers.release();
  }
  expect(sent).toBe(stage === 'view' ? 1 : 0);
});
