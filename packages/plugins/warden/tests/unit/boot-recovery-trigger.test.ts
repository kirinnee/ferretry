import { expect, test } from 'bun:test';
import feature from '../../daemon/features/140-boot-recovery.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';

/**
 * The core boot pass hands a ferret the restart ended to the Warden AFTER the Warden's arming sweep has already looked, so
 * without a nudge the ferret waits for the next interval (two minutes in the walk). Taking a ferret over brings the sweep
 * forward by the loop's own `triggerAfterBoot()` (coalesced and serial already); a refused take, or no loop yet, triggers nothing.
 */
const world = (decision: { allow: boolean }, options: { loop?: boolean } = {}) => {
  const order: string[] = [];
  const triggered: string[] = [];
  const context = {
    nowIso: () => '2026-12-24T12:00:00.000Z',
    bootId: () => 'boot-2',
    configStore: { read: async () => ({}) },
    bootRecovery: {
      take: async (input: { ferret: string }) => {
        order.push(`take:${input.ferret}`);
        return decision;
      },
    },
    late:
      options.loop === false ? {} : { loop: { triggerAfterBoot: () => triggered.push(order.at(-1) ?? 'none') > 0 } },
  } as unknown as WardenContext;
  const contribution = feature.register(context) as unknown as {
    port: { takeBootRecovery: (input: { ferret: string; ask: 'resume' }) => Promise<{ allow: boolean }> };
  };
  return { take: contribution.port.takeBootRecovery, triggered, order };
};

test('a ferret taken over brings the sweep forward, after its row is written', async () => {
  // Arrange
  const w = world({ allow: false });

  // Act
  const decision = await w.take({ ferret: 'a', ask: 'resume' });

  // Assert: the row was taken first, then one trigger
  expect(decision).toEqual({ allow: false });
  expect(w.triggered).toEqual(['take:a']);
});

test('24 ferrets handed over one by one each ask for a sweep and the loop coalesces them', async () => {
  // Arrange
  const w = world({ allow: false });

  // Act
  for (let at = 0; at < 24; at++) await w.take({ ferret: `f${at}`, ask: 'resume' });

  // Assert: one nudge per hand-over; the loop answers false while one is pending (its own rows)
  expect(w.triggered).toHaveLength(24);
});

test('a take the Warden declined triggers nothing', async () => {
  // Arrange
  const w = world({ allow: true });

  // Act
  const decision = await w.take({ ferret: 'a', ask: 'resume' });

  // Assert
  expect(decision).toEqual({ allow: true });
  expect(w.triggered).toEqual([]);
});

test('a ferret handed over before the loop exists is taken without a trigger (arming sweeps at once)', async () => {
  // Arrange
  const w = world({ allow: false }, { loop: false });

  // Act / Assert
  expect(await w.take({ ferret: 'a', ask: 'resume' })).toEqual({ allow: false });
});
