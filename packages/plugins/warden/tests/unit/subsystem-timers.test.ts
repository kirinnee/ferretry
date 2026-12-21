import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Cancel } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

test('the feature timers preserve their order, including the wait list, each cancel called bare', () => {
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
  // The last one is the stray-login catcher's.
  const order = [30, 30, 5, 10, 60, 120, 30, 30, 30];
  expect(trace).toEqual(order.map(seconds => `set ${seconds}`));
  trace.length = 0;
  disarm();
  expect(trace.slice(0, order.length)).toEqual(order.map(seconds => `cancel ${seconds}`));
});
