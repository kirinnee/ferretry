import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ensureDom } from '@ferretry/app/testing';
import { browserForeground, type ForegroundSource, reportDeviceTimeZone } from '../../../app/lib/device-time-zone.ts';

interface World {
  readonly calls: unknown[];
  readonly signals: AbortSignal[];
  active: boolean;
  now: number;
  zone: string;
  fail: boolean;
  readonly foreground: ForegroundSource;
  readonly client: Pick<PluginClient, 'call'>;
  readonly use: () => void;
  readonly stopped: () => boolean;
}

const settle = async (): Promise<void> => {
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
};

function world(): World {
  const calls: unknown[] = [];
  const signals: AbortSignal[] = [];
  let use: () => void = () => {};
  let stopped = false;
  const w: World = {
    calls,
    signals,
    active: true,
    now: 1_000_000,
    zone: 'America/Los_Angeles',
    fail: true,
    foreground: {
      active: () => w.active,
      onUse: next => {
        use = next;
        return () => {
          stopped = true;
        };
      },
    },
    client: {
      call: async (_key, init) => {
        calls.push(init?.body);
        signals.push(init!.signal!);
        if (w.fail) throw new Error('machine locked');
        return undefined as never;
      },
    },
    use: () => use(),
    stopped: () => stopped,
  };
  return w;
}

test('a page in the foreground reports on mount, again at once for a new zone, and tolerates a refused report', async () => {
  const w = world();
  const stop = reportDeviceTimeZone(
    w.client,
    () => w.zone,
    w.foreground,
    () => w.now,
  );
  expect(w.calls).toEqual([{ timeZone: 'America/Los_Angeles' }]);
  w.use();
  expect(w.calls).toHaveLength(1);
  w.zone = 'Asia/Tokyo';
  w.use();
  expect(w.calls).toEqual([{ timeZone: 'America/Los_Angeles' }, { timeZone: 'Asia/Tokyo' }]);
  await settle();
  stop();
  expect(w.stopped()).toBe(true);
  expect(w.signals.every(signal => signal.aborted)).toBe(true);
});

test('a refused report is tried again on the next use, a report in flight is not doubled, and a taken one is remembered', async () => {
  const w = world();
  reportDeviceTimeZone(
    w.client,
    () => w.zone,
    w.foreground,
    () => w.now,
  );
  w.use();
  expect(w.calls).toHaveLength(1);
  await settle();
  w.use();
  expect(w.calls).toHaveLength(2);
  w.fail = false;
  await settle();
  w.use();
  expect(w.calls).toHaveLength(3);
  await settle();
  w.use();
  expect(w.calls).toHaveLength(3);
});

test('an idle background page reports nothing on mount, on a reconnect-like wake or on any event, until it is used', () => {
  const w = world();
  w.active = false;
  reportDeviceTimeZone(
    w.client,
    () => w.zone,
    w.foreground,
    () => w.now,
  );
  w.use();
  expect(w.calls).toEqual([]);
  w.active = true;
  w.use();
  expect(w.calls).toEqual([{ timeZone: 'America/Los_Angeles' }]);
});

test('a device in continuous use says its zone again only after the resend period', async () => {
  const w = world();
  w.fail = false;
  reportDeviceTimeZone(
    w.client,
    () => w.zone,
    w.foreground,
    () => w.now,
  );
  await settle();
  w.now += 299_000;
  w.use();
  expect(w.calls).toHaveLength(1);
  w.now += 2_000;
  w.use();
  expect(w.calls).toHaveLength(2);
});

test('the browser source is the visible, focused page, and input or focus is use', () => {
  ensureDom();
  const events: string[] = [];
  const stop = browserForeground.onUse(() => events.push('use'));
  window.dispatchEvent(new window.Event('focus'));
  window.dispatchEvent(new window.Event('pointerdown'));
  window.dispatchEvent(new window.Event('keydown'));
  document.dispatchEvent(new window.Event('visibilitychange'));
  expect(events).toHaveLength(4);
  expect(typeof browserForeground.active()).toBe('boolean');
  stop();
  window.dispatchEvent(new window.Event('focus'));
  expect(events).toHaveLength(4);
});
