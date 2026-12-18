import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { reportDeviceTimeZone } from '../../../app/lib/device-time-zone.ts';

test('reports the live device zone on mount and reconnect, cancels when unpaired, and tolerates a refused report', async () => {
  const calls: unknown[] = [];
  const signals: AbortSignal[] = [];
  let zone = 'America/Los_Angeles';
  let listener: (live: boolean) => void = () => {};
  let cancelled = false;
  const client: Pick<PluginClient, 'call' | 'feed'> = {
    call: async (_key, init) => {
      calls.push(init?.body);
      signals.push(init!.signal!);
      throw new Error('machine locked');
    },
    feed: {
      isLive: () => false,
      subscribeLive: next => {
        listener = next;
        return () => {
          cancelled = true;
        };
      },
    },
  };
  const stop = reportDeviceTimeZone(client, () => zone);
  listener(false);
  expect(calls).toEqual([{ timeZone: zone }]);
  zone = 'Asia/Tokyo';
  listener(true);
  expect(calls).toEqual([{ timeZone: 'America/Los_Angeles' }, { timeZone: zone }]);
  await Promise.resolve();
  stop();
  expect(cancelled).toBe(true);
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

test('a client without a feed still reports once and can be disposed', async () => {
  let called = 0;
  const stop = reportDeviceTimeZone(
    {
      call: async () => {
        called += 1;
        return undefined as never;
      },
    },
    () => 'UTC',
  );
  await Promise.resolve();
  stop();
  expect(called).toBe(1);
});
