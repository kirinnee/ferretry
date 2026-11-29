import { expect, test } from 'bun:test';
import { RELAY_FALLBACK_LINE } from '../../../app/carriers/router.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { rig } from '../../support/router-rig.ts';

const direct = { kind: 'direct', url: 'https://laptop.example.test' };
const hosted = { kind: 'relay', url: 'wss://hosted.example' };
const off = { kind: 'relay-off' };
const hosts = (): Record<string, ScriptedHost> => ({
  'laptop.example.test': { kind: 'carries', carrier: 'direct' },
  'hosted.example': { kind: 'dead' },
});

test('authoritative relay-off clears the latched warning after the last fallback lane closes', async () => {
  const r = await rig(hosts(), [direct], 'relay', hosted.url, undefined, { chosen: () => false });
  try {
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    first.close?.();
    await Bun.sleep(20);
    r.router.relayPublishedOff(r.fx.daemonId);
    expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
  } finally {
    r.fx.layer.close();
  }
});

test('enabling the relay again restores the relay attempt before default direct fallback', async () => {
  const network = hosts();
  const r = await rig(network, [direct], 'relay', hosted.url, undefined, { chosen: () => false });
  try {
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    r.router.relayPublishedOff(r.fx.daemonId);
    const refreshed = await r.connect({ ...r.daemon, carriers: [direct, off] });
    if (refreshed === undefined) throw new Error('no transport');
    await refreshed.request({ method: 'GET', path: '/v1/off' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
    network['hosted.example'] = { kind: 'carries', carrier: 'relay' };
    const before = r.network.dialled.length;
    const enabled = await r.connect({ ...r.daemon, carriers: [direct, hosted] });
    if (enabled === undefined) throw new Error('no transport');
    await enabled.request({ method: 'GET', path: '/v1/on' });
    expect(r.network.dialled.slice(before).map(url => new URL(url).host)).toEqual(['hosted.example']);
  } finally {
    r.fx.layer.close();
  }
});

test('a pre-refresh walk cannot restore the banner after the daemon says relay-off', async () => {
  const network = hosts();
  network['hosted.example'] = { kind: 'silent' };
  const dialled =
    Promise.withResolvers<ReturnType<import('../../support/browser-network.ts').BrowserNetwork['openSocket']>>();
  const r = await rig(
    network,
    [direct],
    'relay',
    hosted.url,
    browser => url => {
      const socket = browser.openSocket(url);
      if (new URL(url).host === 'hosted.example') dialled.resolve(socket);
      return socket;
    },
    { chosen: () => false },
  );
  try {
    const stale = await r.connect();
    if (stale === undefined) throw new Error('no transport');
    const pending = stale.request({ method: 'GET', path: '/v1/stale' });
    const socket = await dialled.promise;
    r.router.relayPublishedOff(r.fx.daemonId);
    const refreshed = await r.connect({ ...r.daemon, carriers: [direct, off] });
    if (refreshed === undefined) throw new Error('no transport');
    await refreshed.request({ method: 'GET', path: '/v1/off' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
    socket.close(1006, 'scripted failure');
    await pending.catch(() => undefined);
    expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
  } finally {
    r.fx.layer.close();
  }
});
