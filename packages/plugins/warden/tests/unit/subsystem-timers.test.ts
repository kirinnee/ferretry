import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Cancel } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

test('the feature timers preserve their order, including the wait list, each cancel called bare', async () => {
  const fake = fakeKernel({ config: wardenConfig() });
  const trace: string[] = [];
  const clock = {
    ...fake.kernel.clock,
    every: (interval: number, _tick: () => void): Cancel => {
      trace.push(`set ${interval / 1000}`);
      return function cancel(this: unknown): void {
        // A Cancel takes no receiver: one that cares must not stop the rest from being cancelled.
        if (this !== undefined) throw new TypeError('cancelled with a receiver');
        trace.push(`cancel ${interval / 1000}`);
      };
    },
  } as typeof fake.kernel.clock;
  const disarm = createWardenSubsystem({
    kernel: { ...fake.kernel, clock },
    ferrets: new FakeFerrets(),
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
  }).arm();
  // The fourth 30 before the hourly one is the stray-login catcher's.
  // The round for ferrets at work near their login's limit (every 15 s) arms between the 30s and the hourly ones.
  // The scratch guard's hourly tick follows the disk guard's.
  // The clean-up of old notices (every two minutes) arms before the way up for stuck work (every five minutes).
  // The look at pull requests nobody took (every minute) arms last.
  // The stop ladder's look (every 10 s) arms right after the first 10.
  // The words that wait for a lead (every 10 s) arm after the first 30 that follows the second 60.
  const order = [
    15, 30, 15, 5, 10, 10, 60, 120, 60, 30, 10, 30, 30, 30, 15, 3600, 3600, 15, 600, 15, 10, 30, 120, 300, 60,
  ];
  expect(trace).toEqual(order.map(seconds => `set ${seconds}`));
  trace.length = 0;
  const settled = disarm();
  expect(trace.slice(0, order.length)).toEqual(order.map(seconds => `cancel ${seconds}`));
  // Teardown waits for the features' drains: the disarm answers a promise, settled once none has an act in flight.
  await expect(settled).resolves.toBeUndefined();
});
