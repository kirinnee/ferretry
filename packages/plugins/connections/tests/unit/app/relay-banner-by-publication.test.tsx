/**
 * THE RELAY-UNREACHABLE LINE IS HIDDEN ONLY WHILE THE CURRENT STORED CARRIER PUBLICATION SAYS THE RELAY IS OFF ON PURPOSE.
 *
 * The router is the one on the merge base: it measures and latches exactly what it always did. Each row below drives it
 * through a review probe (rounds 1-4 of PR 2744, numbered r1.., r2.., r3.., r4..), publishes the sets the daemon said
 * through the REAL write-back into the REAL stored list, and draws the frame's own line. `router` is what the base router
 * says (so a row that expects a line proves the view adds nothing a real warning needs); `drawn` is what a person reads.
 */
import type { PairedDaemon } from '@ferretry/app';
import { ShellContext, connector, fakeDeviceClaims, render, run, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { jsonResponse } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { expect, test } from 'bun:test';
import { createElement } from 'react';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { PublishedCarriersSchema } from '../../../contract/index.ts';
import { RELAY_FALLBACK_LINE, RELAY_UNDETERMINED_LINE } from '../../../app/carriers/router.ts';
import { relayFallbackView } from '../../../app/features/carrier/relay-fallback-notice.tsx';
import { watchCarriers } from '../../../app/lib/carrier-watch.ts';
import { carrierWriteBack } from '../../../app/lib/carrier-write-back.ts';
import {
  RELAY_CAUSE_LINES,
  RELAY_OFF_LINE,
  relayLineToSay,
  relayOffByChoice,
  withoutRelayBlame,
} from '../../../app/lib/relay-off-by-choice.ts';
import { chooseConnection, type ConnectionMethod } from '../../../app/lib/connection.ts';
import type { Rig } from '../../support/router-rig.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const direct = { kind: 'direct', url: 'https://laptop.example.test' };
const hosted = { kind: 'relay', url: 'wss://hosted.example' };
const loopback = { kind: 'relay', url: 'ws://127.0.0.1:7498' };
const relay = { kind: 'relay', url: 'wss://relay.example.test' };
const off = { kind: 'relay-off', reason: 'owner-off' };
const operatorOff = { kind: 'relay-off', reason: 'operator-disabled' };
const directoryFailed = { kind: 'relay-off', reason: 'discovery-failed' };
/** What an older daemon published: the marker alone. */
const unreasoned = { kind: 'relay-off' };
const directHost = { 'laptop.example.test': { kind: 'carries', carrier: 'direct' } } as const;
const hostedDead = { ...directHost, 'hosted.example': { kind: 'dead' } } as const;
const NO_CLIENT = {} as never;

/**
 * The shell's `DaemonList` as the write-back and the frame's view use it (a plugin's tests reach the app package only
 * through its contract): one record, `get`, `setCarriers` replacing its set, and the live snapshot a view subscribes to.
 */
function storedList(first: PairedDaemon) {
  let record = first;
  let snapshot = { daemons: [record] as readonly PairedDaemon[], selected: null };
  const listeners = new Set<() => void>();
  return {
    get: (daemon: string): PairedDaemon | undefined => (daemon === record.daemon ? record : undefined),
    setCarriers: (_daemon: string, carriers: readonly unknown[]): void => {
      record = { ...record, carriers: [...carriers] };
      snapshot = { daemons: [record], selected: null };
      for (const listener of [...listeners]) listener();
    },
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The stored list for the rig's pairing, and the real write-back that replaces its set with the daemon's answer. */
function stored(r: Rig) {
  const list = storedList(r.daemon);
  const initial = r.daemon;
  const writeBack = carrierWriteBack(list);
  return {
    list,
    initial,
    /** The daemon's latest answer, accepted. */
    publish: (set: readonly unknown[]) => void writeBack.begin(r.fx.daemonId)(set as never),
    /** What a person reads in the frame's own line right now. */
    drawn: (r2: Rig): string | undefined => {
      const text = frame(r2);
      return [RELAY_FALLBACK_LINE, RELAY_UNDETERMINED_LINE].find(line => text.includes(line));
    },
    /** Everything the frame's own line says, as one string. */
    text: (r2: Rig): string => frame(r2),
  };
  function frame(r2: Rig): string {
    const View = relayFallbackView(() => r2.router);
    const shell = { runtime: { daemons: { snapshot: () => list.snapshot(), subscribe: list.subscribe } } } as never;
    const tree = render(
      createElement(
        ShellContext.Provider,
        { value: shell },
        createElement(View, { daemon: r2.fx.daemonId, client: NO_CLIENT }),
      ),
    );
    const text = JSON.stringify(tree.toJSON());
    run(() => tree.unmount());
    return text;
  }
}

test('r1: the relay switched off after a fallback closed: the line goes', async () => {
  const r = await rig(hostedDead, [direct], 'relay', hosted.url, undefined, { chosen: () => false });
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    first.close?.();
    await Bun.sleep(20);
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    // Still ON as far as the stored set says: the real warning is drawn, exactly as the router has it.
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
    s.publish([direct, off]);
    expect(s.drawn(r)).toBeUndefined();
  } finally {
    r.fx.layer.close();
  }
});

test('r1: off, then the relay on again: the line is back whenever the relay fails', async () => {
  const r = await rig(hostedDead, [direct], 'relay', hosted.url, undefined, { chosen: () => false });
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    s.publish([direct, off]);
    expect(s.drawn(r)).toBeUndefined();
    s.publish([direct, hosted]);
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('r1: a walk begun before "relay off" failing late cannot bring the line back', async () => {
  const dialled = Promise.withResolvers<BrowserSocket>();
  const r = await rig(
    { ...directHost, 'hosted.example': { kind: 'silent' } },
    [direct],
    'relay',
    hosted.url,
    network => url => {
      const socket = network.openSocket(url);
      if (new URL(url).host === 'hosted.example') dialled.resolve(socket);
      return socket;
    },
    { chosen: () => false },
  );
  try {
    const s = stored(r);
    const stale = await r.connect();
    if (stale === undefined) throw new Error('no transport');
    const pending = stale.request({ method: 'GET', path: '/v1/stale' });
    const socket = await dialled.promise;
    s.publish([direct, off]);
    const refreshed = await r.connect({ ...r.daemon, carriers: [direct, off] });
    if (refreshed === undefined) throw new Error('no transport');
    await refreshed.request({ method: 'GET', path: '/v1/off' });
    socket.close(1006, 'scripted failure');
    await pending.catch(() => undefined);
    expect(s.drawn(r)).toBeUndefined();
  } finally {
    r.fx.layer.close();
  }
});

test('r2: an enabled relay at an unused loopback port still warns', async () => {
  const r = await rig(
    directHost,
    [direct, loopback],
    'relay',
    null,
    network => url => {
      if (new URL(url).host !== '127.0.0.1:7498') return network.openSocket(url);
      return new WebSocket(url) as unknown as BrowserSocket;
    },
    { chosen: () => false },
  );
  try {
    const s = stored(r);
    s.publish([direct, loopback]);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    await transport.request({ method: 'GET', path: '/v1/carriers' });
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers direct']);
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('r2: off, then the same failing relay address on again: the line is told', async () => {
  const r = await rig(directHost, [direct, loopback], 'relay', null, undefined, { chosen: () => false });
  try {
    const s = stored(r);
    s.publish([direct, loopback]);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    s.publish([direct, off]);
    expect(s.drawn(r)).toBeUndefined();
    s.publish([direct, loopback]);
    const enabled = await r.connect({ ...r.daemon, carriers: [direct, loopback] });
    if (enabled === undefined) throw new Error('no transport');
    await enabled.request({ method: 'GET', path: '/v1/on' });
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('r2: a directory failure after discovery is switched back on is told (undetermined, no marker)', async () => {
  const r = await rig(directHost, [direct, loopback], 'relay', null, undefined, {
    chosen: () => false,
    relayUndetermined: async () => true,
  });
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    s.publish([direct, off]);
    const offTransport = await r.connect({ ...r.daemon, carriers: [direct, off] });
    if (offTransport === undefined) throw new Error('no transport');
    await offTransport.request({ method: 'GET', path: '/v1/off' });
    expect(s.drawn(r)).toBeUndefined();
    s.publish([direct]);
    const enabled = await r.connect({ ...r.daemon, carriers: [direct] });
    if (enabled === undefined) throw new Error('no transport');
    await enabled.request({ method: 'GET', path: '/v1/on' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_UNDETERMINED_LINE);
    expect(s.drawn(r)).toBe(RELAY_UNDETERMINED_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('r3: after an off refresh, an old transport opening a control lane draws no line', async () => {
  const relaySocket = Promise.withResolvers<BrowserSocket>();
  const r = await rig(
    { ...directHost, 'relay.example.test': { kind: 'silent' } },
    [direct],
    'relay',
    'wss://relay.example.test',
    network => url => {
      const socket = network.openSocket(url);
      if (new URL(url).host === 'relay.example.test') relaySocket.resolve(socket);
      return socket;
    },
    { chosen: () => false },
  );
  try {
    const s = stored(r);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    const liveWalk = transport.request({ method: 'GET', path: '/v1/main' });
    const socket = await relaySocket.promise;
    s.publish([direct, off]);
    await transport.request({ method: 'GET', path: '/v1/tunnel' });
    socket.close(1006, 'scripted relay loss');
    await liveWalk;
    expect(carriedOver(r.fx)).toEqual(['/v1/tunnel direct', '/v1/main direct']);
    expect(s.drawn(r)).toBeUndefined();
  } finally {
    r.fx.layer.close();
  }
});

test('r3: discovery on again, an old off-record control lane cannot hide the live directory failure', async () => {
  const directoryAsked = Promise.withResolvers<void>();
  const directoryFailed = Promise.withResolvers<boolean>();
  const r = await rig(directHost, [direct, off], 'relay', null, undefined, {
    chosen: () => false,
    relayUndetermined: () => {
      directoryAsked.resolve();
      return directoryFailed.promise;
    },
  });
  try {
    const s = stored(r);
    const before = await r.connect();
    const held = await r.connect();
    const after = await r.connect({ ...r.daemon, carriers: [direct] });
    if (before === undefined || held === undefined || after === undefined) throw new Error('no transport');
    s.publish([direct]);
    await before.request({ method: 'GET', path: '/v1/tunnel' });
    const liveWalk = after.request({ method: 'GET', path: '/v1/main' });
    await directoryAsked.promise;
    await held.request({ method: 'GET', path: '/v1/tunnel' });
    directoryFailed.resolve(true);
    await liveWalk;
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_UNDETERMINED_LINE);
    expect(s.drawn(r)).toBe(RELAY_UNDETERMINED_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('r4 (Sol 1): a stale OFF snapshot reaching the router after ON cannot hide the new directory failure', async () => {
  const claimHeld = Promise.withResolvers<void>();
  const releaseClaim = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const failDirectory = Promise.withResolvers<boolean>();
  const r = await rig(directHost, [direct], 'relay', null, undefined, {
    chosen: () => false,
    relayUndetermined: () => {
      asked.resolve();
      return failDirectory.promise;
    },
  });
  try {
    const s = stored(r);
    const device = await r.fx.paired('epoch');
    const stale: PairedDaemon = { ...r.daemon, deviceId: device.deviceId, carriers: [direct, off] };
    const current: PairedDaemon = { ...stale, carriers: [direct] };
    const crypto = new WebCryptoRelayCrypto();
    const claims = fakeDeviceClaims({
      claims: {
        [r.fx.daemonId]: {
          deviceId: device.deviceId,
          key: crypto.deviceKeyHandle(device.privateKey),
          appSession: device.appSession,
        },
      },
    });
    const connect = connector({
      crypto,
      claims: {
        ...claims,
        claim: async daemon => {
          if (daemon === stale) {
            claimHeld.resolve();
            await releaseClaim.promise;
          }
          return claims.claim(daemon);
        },
      },
      carriers: [r.router.dialer()],
      direct: () => {
        throw new Error('router must provide the dial');
      },
    });
    // OFF was published first, then ON: the current stored publication is ON.
    s.publish([direct, off]);
    const staleOpening = connect(stale);
    await claimHeld.promise;
    s.publish([direct]);
    const latest = await connect(current);
    if (latest === undefined) throw new Error('no latest transport');
    const main = latest.request({ method: 'GET', path: '/v1/main' });
    await asked.promise;
    releaseClaim.resolve();
    const old = await staleOpening;
    if (old === undefined) throw new Error('no stale transport');
    await old.request({ method: 'GET', path: '/v1/tunnel' });
    failDirectory.resolve(true);
    await main;
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_UNDETERMINED_LINE);
    expect(s.drawn(r)).toBe(RELAY_UNDETERMINED_LINE);
  } finally {
    releaseClaim.resolve();
    failDirectory.resolve(true);
    r.fx.layer.close();
  }
});

test('r4 (Sol 2): OFF then ON at the same relay URL during one walk, the relay then failing: the warning is drawn', async () => {
  const started = Promise.withResolvers<BrowserSocket>();
  const r = await rig(
    { ...directHost, 'relay.example.test': { kind: 'silent' } },
    [direct, relay],
    'relay',
    null,
    network => url => {
      const socket = network.openSocket(url);
      if (new URL(url).host === 'relay.example.test') started.resolve(socket);
      return socket;
    },
    { chosen: () => false },
  );
  const s = stored(r);
  const accepted = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let replies = 0;
  let refresh: (() => void) | undefined;
  let stop: (() => void) | undefined;
  try {
    const transport = await r.connect(s.initial);
    if (transport === undefined) throw new Error('no transport');
    const main = transport.request({ method: 'GET', path: '/v1/main' });
    const socket = await started.promise;
    stop = watchCarriers({
      daemon: r.fx.daemonId,
      client: {
        call: async () => ({ carriers: replies === 0 ? [direct, off] : [direct, relay] }),
        subscribe: (_event: unknown, listener: () => void) => {
          refresh = listener;
          return () => undefined;
        },
      } as unknown as PluginClient,
      writeBack: carrierWriteBack(s.list),
      onAnswer: () => void accepted[replies++]?.resolve(),
    });
    await accepted[0]!.promise;
    refresh?.();
    await accepted[1]!.promise;
    expect(s.list.get(r.fx.daemonId)?.carriers).toEqual([direct, relay]);
    socket.close(1006, 'scripted loss after re-enable');
    await main;
    expect(carriedOver(r.fx)).toEqual(['/v1/main direct']);
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    stop?.();
    r.fx.layer.close();
  }
});

test('off on purpose from the start (no walk ever blamed it) draws nothing; a record that is not stored says nothing', async () => {
  const r = await rig(directHost, [direct, off], 'relay', null, undefined, { chosen: () => false });
  try {
    const s = stored(r);
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    await transport.request({ method: 'GET', path: '/v1/first' });
    expect(s.drawn(r)).toBeUndefined();
    expect(relayOffByChoice([], r.fx.daemonId)).toBe(false);
    expect(relayLineToSay(RELAY_FALLBACK_LINE, [], r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    r.fx.layer.close();
  }
});

test('the card: a fallback sentence the router left as the choice’s reason is replaced while the relay is off by choice, and kept when it is on', () => {
  const method: ConnectionMethod = { kind: 'direct', daemonUrl: 'https://laptop.example.test' };
  const chosen = { ...chooseConnection([{ method, reachable: true }]), reason: RELAY_FALLBACK_LINE };
  expect(withoutRelayBlame(chosen, 'owner-off')).toMatchObject({ reason: RELAY_OFF_LINE });
  expect(withoutRelayBlame(chosen, undefined)).toBe(chosen);
  expect(withoutRelayBlame(chosen, 'operator-disabled')).toMatchObject({
    reason: `${RELAY_FALLBACK_LINE} ${RELAY_CAUSE_LINES['operator-disabled']}`,
  });
  const other = { ...chooseConnection([{ method, reachable: true }]) };
  expect(withoutRelayBlame(other, 'owner-off')).toBe(other);
  expect(withoutRelayBlame(undefined, 'owner-off')).toBeUndefined();
  // keep the unused import honest: the rig response helper is part of the probes' shape.
  expect(jsonResponse).toBeFunction();
});

/** The relay ON at an unused loopback port and failing, so the router measures its real fallback line. */
async function failingRelay() {
  return rig(directHost, [direct, loopback], 'relay', null, undefined, { chosen: () => false });
}

test('r5 (Sol 1): "relay off" with NO reason (an older daemon) keeps the warning', async () => {
  const r = await failingRelay();
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    s.publish([direct, unreasoned]);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
    expect(relayOffByChoice([{ ...r.daemon, carriers: [direct, unreasoned] }], r.fx.daemonId)).toBe(false);
  } finally {
    r.fx.layer.close();
  }
});

test('r5 (Sol 1): a reason this reader does not know keeps the warning, and the set is still stored', async () => {
  const r = await failingRelay();
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    s.publish([direct, { kind: 'relay-off', reason: 'from-a-newer-daemon' }]);
    expect(s.list.get(r.fx.daemonId)?.carriers).toHaveLength(2);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    r.fx.layer.close();
  }
});

for (const [reason, marker] of [
  ['operator-disabled', operatorOff],
  ['discovery-failed', directoryFailed],
] as const) {
  test(`r5 (Sol 1): ${reason} keeps the real warning and names the cause`, async () => {
    const r = await failingRelay();
    try {
      const s = stored(r);
      const first = await r.connect();
      if (first === undefined) throw new Error('no transport');
      await first.request({ method: 'GET', path: '/v1/first' });
      s.publish([direct, marker]);
      expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
      expect(s.text(r)).toContain(RELAY_CAUSE_LINES[reason]);
      expect(s.text(r)).not.toContain('by your choice');
    } finally {
      r.fx.layer.close();
    }
  });
}

test('r5 (Sol 1): owner-off hides the warning and says no cause', async () => {
  const r = await failingRelay();
  try {
    const s = stored(r);
    const first = await r.connect();
    if (first === undefined) throw new Error('no transport');
    await first.request({ method: 'GET', path: '/v1/first' });
    s.publish([direct, off]);
    expect(s.text(r)).not.toContain(RELAY_FALLBACK_LINE);
    for (const line of Object.values(RELAY_CAUSE_LINES)) expect(s.text(r)).not.toContain(line);
  } finally {
    r.fx.layer.close();
  }
});

test('r5 (Sol 2): a slow earlier OFF answer landing after a newer ON answer keeps the ON set and its warning', async () => {
  const started = Promise.withResolvers<BrowserSocket>();
  const r = await rig(
    { ...directHost, 'relay.example.test': { kind: 'silent' } },
    [direct, relay],
    'relay',
    null,
    network => url => {
      const socket = network.openSocket(url);
      if (new URL(url).host === 'relay.example.test') started.resolve(socket);
      return socket;
    },
    { chosen: () => false },
  );
  const s = stored(r);
  const answers: Array<PromiseWithResolvers<unknown>> = [];
  let refresh: (() => void) | undefined;
  let stop: (() => void) | undefined;
  const answered: unknown[] = [];
  try {
    const transport = await r.connect(s.initial);
    if (transport === undefined) throw new Error('no transport');
    const main = transport.request({ method: 'GET', path: '/v1/main' });
    const socket = await started.promise;
    stop = watchCarriers({
      daemon: r.fx.daemonId,
      client: {
        call: () => {
          const pending = Promise.withResolvers<unknown>();
          answers.push(pending);
          return pending.promise;
        },
        subscribe: (_event: unknown, listener: () => void) => {
          refresh = listener;
          return () => undefined;
        },
      } as unknown as PluginClient,
      writeBack: carrierWriteBack(s.list),
      onAnswer: carriers => void answered.push(carriers),
    });
    // The OLDER request (asked first) will say OFF, slowly; the NEWER one says ON, and lands first.
    await Bun.sleep(5);
    refresh?.();
    await Bun.sleep(5);
    expect(answers).toHaveLength(2);
    answers[1]!.resolve({ carriers: [direct, relay] });
    await Bun.sleep(20);
    answers[0]!.resolve({ carriers: [direct, off] });
    await Bun.sleep(20);
    expect(s.list.get(r.fx.daemonId)?.carriers).toEqual([direct, relay]);
    expect(answered).toEqual([[direct, relay]]);
    socket.close(1006, 'scripted loss');
    await main;
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    expect(s.drawn(r)).toBe(RELAY_FALLBACK_LINE);
  } finally {
    stop?.();
    r.fx.layer.close();
  }
});

test('r5 (Sol 2): the write-back itself drops an older refresh that lands after a newer one, for the same daemon', async () => {
  const r = await failingRelay();
  try {
    const s = stored(r);
    const writeBack = carrierWriteBack(s.list);
    const older = writeBack.begin(r.fx.daemonId);
    const newer = writeBack.begin(r.fx.daemonId);
    expect(newer([direct, relay] as never)).toBe(true);
    expect(older([direct, off] as never)).toBe(false);
    expect(s.list.get(r.fx.daemonId)?.carriers).toEqual([direct, relay]);
    // A newer answer still replaces an older one that already landed.
    const later = writeBack.begin(r.fx.daemonId);
    expect(later([direct, off] as never)).toBe(true);
    expect(s.list.get(r.fx.daemonId)?.carriers).toEqual([direct, off]);
  } finally {
    r.fx.layer.close();
  }
});

test('the wire: relay-off takes an optional reason, and one a reader does not know reads as none', () => {
  for (const [entry, reason] of [
    [{ kind: 'relay-off' }, undefined],
    [{ kind: 'relay-off', reason: 'owner-off' }, 'owner-off'],
    [{ kind: 'relay-off', reason: 'operator-disabled' }, 'operator-disabled'],
    [{ kind: 'relay-off', reason: 'discovery-failed' }, 'discovery-failed'],
    [{ kind: 'relay-off', reason: 'invented' }, undefined],
  ] as const) {
    const parsed = PublishedCarriersSchema.parse([entry]);
    expect((parsed[0] as { reason?: unknown }).reason).toBe(reason);
  }
});
