/**
 * The relay posture is read from the latest published carrier record on EVERY publish (a republish of the same address
 * included) and never latched. This is the whole transition table: each row is one way the daemon's word can change
 * under a walk, and a real relay or directory failure must surface exactly as it does without any "relay off" word.
 */
import { expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { RELAY_FALLBACK_LINE, RELAY_UNDETERMINED_LINE } from '../../../app/carriers/router.ts';
import type { BrowserNetwork, ScriptedHost } from '../../support/browser-network.ts';
import { carriedOver, type Rig, rig } from '../../support/router-rig.ts';

const direct = { kind: 'direct', url: 'https://laptop.example.test' };
const hosted = { kind: 'relay', url: 'wss://hosted.example' };
const unused = { kind: 'relay', url: 'ws://127.0.0.1:7498' };
const off = { kind: 'relay-off' };
const hosts = (): Record<string, ScriptedHost> => ({
  'laptop.example.test': { kind: 'carries', carrier: 'direct' },
  'hosted.example': { kind: 'dead' },
});
const directNetwork = { 'laptop.example.test': { kind: 'carries', carrier: 'direct' } } as const;

const hostsDialled = (r: Rig, from: number): string[] => r.network.dialled.slice(from).map(url => new URL(url).host);
const walk = async (r: Rig, path: string, carriers?: object[]): Promise<void> => {
  const transport = await r.connect(carriers === undefined ? undefined : { ...r.daemon, carriers });
  if (transport === undefined) throw new Error('no transport');
  await transport.request({ method: 'GET', path });
};

const rows: readonly { readonly name: string; readonly run: () => Promise<void> }[] = [
  {
    name: 'r1.1 relay off clears the latched warning after the last fallback lane closes',
    run: async () => {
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
    },
  },
  {
    name: 'r1.2 a walk begun before the off word cannot put the banner back',
    run: async () => {
      const network = hosts();
      network['hosted.example'] = { kind: 'silent' };
      const dialled = Promise.withResolvers<BrowserSocket>();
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
        await walk(r, '/v1/off', [direct, off]);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
        socket.close(1006, 'scripted failure');
        await pending.catch(() => undefined);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r1.3 relay published again after off is tried before the old direct stand-in',
    run: async () => {
      const network = hosts();
      const r = await rig(network, [direct], 'relay', hosted.url, undefined, { chosen: () => false });
      try {
        await walk(r, '/v1/first');
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
        r.router.relayPublishedOff(r.fx.daemonId);
        await walk(r, '/v1/off', [direct, off]);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
        network['hosted.example'] = { kind: 'carries', carrier: 'relay' };
        const before = r.network.dialled.length;
        await walk(r, '/v1/on', [direct, hosted]);
        expect(hostsDialled(r, before)).toEqual(['hosted.example']);
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r2.1 off then the SAME relay address again: the relay is tried and its failure is told',
    run: async () => {
      const r = await rig(directNetwork, [direct, unused], 'relay', null, undefined, { chosen: () => false });
      try {
        await walk(r, '/v1/first');
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
        r.router.relayPublishedOff(r.fx.daemonId);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
        const before = r.network.dialled.length;
        await walk(r, '/v1/on', [direct, unused]);
        expect(hostsDialled(r, before)).toEqual(['127.0.0.1:7498', 'laptop.example.test']);
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r2.2 off then discovery on with an undetermined directory: the directory failure is told',
    run: async () => {
      const r = await rig(directNetwork, [direct, unused], 'relay', null, undefined, {
        chosen: () => false,
        relayUndetermined: async () => true,
      });
      try {
        await walk(r, '/v1/first');
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
        r.router.relayPublishedOff(r.fx.daemonId);
        await walk(r, '/v1/off', [direct, off]);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
        await walk(r, '/v1/on', [direct]);
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_UNDETERMINED_LINE);
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r2.3 a lane lost while another lives: off then a republish does not restore the old reason',
    run: async () => {
      const directSockets: BrowserSocket[] = [];
      const r = await rig(
        directNetwork,
        [direct, unused],
        'relay',
        null,
        (network: BrowserNetwork) => url => {
          const socket = network.openSocket(url);
          if (new URL(url).host === 'laptop.example.test') directSockets.push(socket);
          return socket;
        },
        { chosen: () => false },
      );
      try {
        const first = await r.connect();
        const second = await r.connect();
        if (first === undefined || second === undefined) throw new Error('no transport');
        await first.request({ method: 'GET', path: '/v1/first' });
        await second.request({ method: 'GET', path: '/v1/second' });
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
        const normalRoute = r.fx.route;
        const started = Promise.withResolvers<void>();
        r.fx.route = async () => {
          started.resolve();
          return new Promise(() => undefined);
        };
        const pending = second.request({ method: 'POST', path: '/v1/pending' }).catch(error => error);
        await started.promise;
        directSockets[1]?.close(1011, 'scripted request loss');
        expect(await pending).toBeInstanceOf(Error);
        expect(r.router.choice(r.fx.daemonId)).toBeUndefined();
        r.fx.route = normalRoute;
        r.router.relayPublishedOff(r.fx.daemonId);
        await walk(r, '/v1/off', [direct, off]);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
        expect(r.router.choice(r.fx.daemonId)?.reason).not.toBe(RELAY_FALLBACK_LINE);
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r3.1 ON->OFF: a transport still holding the old snapshot opens its control lane mid-walk and cannot restore the banner',
    run: async () => {
      const relaySocket = Promise.withResolvers<BrowserSocket>();
      const r = await rig(
        { 'laptop.example.test': { kind: 'carries', carrier: 'direct' }, 'hosted.example': { kind: 'silent' } },
        [direct],
        'relay',
        hosted.url,
        browser => url => {
          const socket = browser.openSocket(url);
          if (new URL(url).host === 'hosted.example') relaySocket.resolve(socket);
          return socket;
        },
        { chosen: () => false },
      );
      try {
        const transport = await r.connect();
        if (transport === undefined) throw new Error('no transport');
        const liveWalk = transport.request({ method: 'GET', path: '/v1/main' });
        const relay = await relaySocket.promise;
        r.router.relayPublishedOff(r.fx.daemonId);
        await transport.request({ method: 'GET', path: '/v1/tunnel' });
        relay.close(1006, 'scripted relay loss');
        await liveWalk;
        expect(carriedOver(r.fx)).toEqual(['/v1/tunnel direct', '/v1/main direct']);
        expect(r.router.relayFallback(r.fx.daemonId)).toBeUndefined();
      } finally {
        r.fx.layer.close();
      }
    },
  },
  {
    name: 'r3.2 OFF->ON, undetermined directory: an old off-snapshot control lane cannot hide the live directory failure',
    run: async () => {
      const directoryAsked = Promise.withResolvers<void>();
      const directoryFailed = Promise.withResolvers<boolean>();
      const r = await rig(directNetwork, [direct, off], 'relay', null, undefined, {
        chosen: () => false,
        relayUndetermined: () => {
          directoryAsked.resolve();
          return directoryFailed.promise;
        },
      });
      try {
        const before = await r.connect();
        const held = await r.connect();
        const after = await r.connect({ ...r.daemon, carriers: [direct] });
        if (before === undefined || held === undefined || after === undefined) throw new Error('no transport');
        await before.request({ method: 'GET', path: '/v1/tunnel' });
        const liveWalk = after.request({ method: 'GET', path: '/v1/main' });
        await directoryAsked.promise;
        await held.request({ method: 'GET', path: '/v1/tunnel' });
        directoryFailed.resolve(true);
        await liveWalk;
        expect(carriedOver(r.fx)).toEqual(['/v1/tunnel direct', '/v1/tunnel direct', '/v1/main direct']);
        expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_UNDETERMINED_LINE);
      } finally {
        r.fx.layer.close();
      }
    },
  },
];

for (const row of rows) test(row.name, row.run);
