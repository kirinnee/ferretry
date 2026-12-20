import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { readDeliveryChannel } from '../../../daemon/lib/attempts/admission-channel.ts';

test('an absent launch reader stays on Mailbox without starting a timer', async () => {
  expect(
    await readDeliveryChannel(
      {},
      {
        after: () => {
          throw new Error('unexpected timer');
        },
      },
    ),
  ).toBeUndefined();
});

test('admission returns the Tail channel kind and cancels its bound after a successful read', async () => {
  let cancelled = 0;
  let delay: unknown;
  expect(
    await readDeliveryChannel(
      { deliveryChannel: async () => 'app-server' },
      {
        after: ms => {
          delay = ms;
          return () => {
            cancelled += 1;
          };
        },
      },
    ),
  ).toBe('app-server');
  expect(delay).toBe(1_000);
  expect(cancelled).toBe(1);
  expect(await readDeliveryChannel({ deliveryChannel: async () => 'typed' }, fixedClock())).toBe('typed');
});

test('unknown, failed, synchronously thrown and unreadable clock reads stay on Mailbox', async () => {
  expect(await readDeliveryChannel({ deliveryChannel: async () => undefined }, fixedClock())).toBeUndefined();
  expect(
    await readDeliveryChannel(
      {
        deliveryChannel: async () => {
          throw new Error('invented read failure');
        },
      },
      fixedClock(),
    ),
  ).toBeUndefined();
  expect(
    await readDeliveryChannel(
      {
        deliveryChannel: () => {
          throw new Error('invented synchronous failure');
        },
      },
      fixedClock(),
    ),
  ).toBeUndefined();
  expect(
    await readDeliveryChannel(
      { deliveryChannel: async () => 'typed' },
      {
        after: () => {
          throw new Error('invented clock failure');
        },
      },
    ),
  ).toBeUndefined();
});

test('the one-second bound releases admission, and a late answer cannot change it', async () => {
  const clock = fixedClock();
  let answer!: (channel: 'app-server') => void;
  let finished = false;
  const reading = readDeliveryChannel(
    {
      deliveryChannel: () =>
        new Promise(resolve => {
          answer = resolve;
        }),
    },
    clock,
  ).then(value => {
    finished = true;
    return value;
  });
  await clock.advance(999);
  expect(finished).toBe(false);
  await clock.advance(1);
  expect(await reading).toBeUndefined();
  answer('app-server');
  await Promise.resolve();
  expect(await reading).toBeUndefined();
});
