/** How often the list of phones is read: once a minute at rest, at once when the daemon says it changed. */
import { ensureDom, installManualClock, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { expect, test } from 'bun:test';
import { usePhones } from '../../../app/hooks/use-phones.ts';

/** The daemon's event feed, driven by hand. */
const eventFeed = () => {
  let live = true;
  const heard = new Set<(live: boolean) => void>();
  return {
    feed: {
      isLive: () => live,
      tellsAll: () => true,
      subscribeLive: (listener: (live: boolean) => void) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    },
    turn: (on: boolean) => {
      live = on;
      for (const listener of heard) listener(on);
    },
  };
};

ensureDom();

test('reads the list once a minute at rest, at once on a word of the daemon, and at its old pace without a live feed', async () => {
  const clock = installManualClock();
  try {
    const { feed, turn } = eventFeed();
    let heard: (change: Record<string, never>) => void = () => undefined;
    let reads = 0;
    const client = {
      call: async () => {
        reads += 1;
        return { phones: [] };
      },
      subscribe: (_event: unknown, listener: typeof heard) => {
        heard = listener;
        return () => undefined;
      },
      feed,
    } as unknown as PluginClient;
    function Shown() {
      usePhones(client);
      return null;
    }
    const flush = async () =>
      await interact(async () => {
        for (let turnOf = 0; turnOf < 20; turnOf += 1) await Promise.resolve();
      });
    const over = async (seconds: number): Promise<number> => {
      const before = reads;
      for (let gone = 0; gone < seconds; gone += 5) {
        await interact(() => clock.advance(5_000));
        await flush();
      }
      return reads - before;
    };
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const view = await mount(<Shown />);
    await flush();
    await over(30);
    expect(await over(240)).toBe(4);
    const before = reads;
    await interact(() => heard({}));
    await flush();
    expect(reads - before).toBe(1);
    turn(false);
    expect(await over(60)).toBe(12);
    await interact(() => turn(true));
    await flush();
    await over(30);
    expect(await over(120)).toBe(2);
    await view.unmount();
  } finally {
    clock.restore();
  }
});
