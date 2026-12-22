import { expect, spyOn, test } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import app from '../../../app/index.ts';
import { DaemonUsageStore } from '../../../app/lib/usage-store.ts';
import { browserClock } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';

const FEED = {
  at: '2026-12-16T12:00:00.000Z',
  stale: false,
  accounts: [
    { agent: 'work', authOk: true, atLimit: false, fiveHourPercent: 42, balance: { amount: 3, currency: 'USD' } },
  ],
};

test('one poll serves every reader, a hidden page asks nothing, and the last reader out stops it', async () => {
  let tick: (() => void) | undefined;
  let stopped = 0;
  const every = spyOn(browserClock, 'every').mockImplementation(run => {
    tick = run;
    return () => {
      stopped += 1;
    };
  });
  let hidden = false;
  let asked = 0;
  const store = new DaemonUsageStore(
    {
      usage: async () => {
        asked += 1;
        return FEED;
      },
    },
    { isHidden: () => hidden },
  );
  const first = store.watch();
  const second = store.watch();
  await store.refresh();
  expect([asked, every.mock.calls.length]).toEqual([1, 1]);
  hidden = true;
  tick?.();
  expect(asked).toBe(1);
  hidden = false;
  tick?.();
  expect(asked).toBe(2);
  first();
  first();
  expect(stopped).toBe(0);
  second();
  expect(stopped).toBe(1);
  every.mockRestore();
});

test('a failed or unreadable answer keeps the last good feed and says why; what a ferret stamped wins over it', async () => {
  let answer: () => unknown = () => FEED;
  const store = new DaemonUsageStore({ usage: async () => answer() });
  expect(store.quotaFor('work')).toBeNull();
  expect(await store.refresh()).toBe(true);
  expect(store.quotaFor('work')).toMatchObject({ fiveHourPercent: 42, balance: { amount: 3 } });
  expect(store.quotaFor('work', { usage5hPercent: 91 })?.fiveHourPercent).toBe(91);
  answer = () => ({ accounts: 'none' });
  expect(await store.refresh()).toBe(false);
  answer = () => {
    throw new Error('the carrier is down');
  };
  await store.refresh();
  expect(store.getSnapshot()).toMatchObject({ status: 'error', error: 'the carrier is down', feed: FEED });
});

test('an unpaired machine’s usage leaves this browser, a read still on its way included, and no other machine’s', async () => {
  const cleared = spyOn(DaemonUsageStore.prototype, 'clear');
  for (const daemon of ['alpha', 'beta']) {
    const client = fakeClient({});
    noteClientDaemon(client, daemon);
    app.build?.({ manifest: app.manifest, client } as never);
  }
  const { forget } = (app as unknown as { shell: { forget: (daemon: string) => void } }).shell;
  forget('alpha');
  forget('alpha');
  forget('never-paired');
  expect(cleared).toHaveBeenCalledTimes(1);
  cleared.mockRestore();

  let arrive: (feed: unknown) => void = () => {};
  const store = new DaemonUsageStore({
    usage: async () =>
      await new Promise(resolve => {
        arrive = resolve;
      }),
  });
  const reading = store.refresh();
  store.clear();
  arrive(FEED);
  expect(await reading).toBe(false);
  expect([store.getSnapshot().feed, store.quotaFor('work')]).toEqual([null, null]);
});
