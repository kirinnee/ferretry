/**
 * THE TUNNEL AND THE RELAY ARE RACED (`docs/relay-protocol.md` §15, "the race"; `app/carriers/router.ts`).
 *
 * Where a published tunnel is followed by a relay (the unchosen default, and Auto), the tunnel is dialled now and the
 * relay after a head start, or at once when the tunnel fails first; the first socket to deliver the daemon's first frame
 * carries the session, and the other is closed having been sent nothing. Real kernel session layer, scripted network,
 * hand-fired timers: the head start is the one timer of 1 s (no round trip is known), fired by hand.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActiveCarrierCard } from '../../../app/features/carrier/active-carrier-card.tsx';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { raceHeadStartMs } from '../../../app/carriers/router.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { BUSY_RETRIES_MAX } from '../../../app/lib/keepalive-timing.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import type { PairedDaemon } from '@ferretry/app';
import { armed, carriedOver, promptBusyRetries, type Rig, rig, until } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const RELAY = 'wss://relay.example';
const TUNNEL_URL = 'https://abc.tunnel.example';
const DIRECT_HOST = new URL(DIRECT).host;
const RELAY_HOST = new URL(RELAY).host;
const TUNNEL_HOST = new URL(TUNNEL_URL).host;
const PUBLISHED = [
  { kind: 'tunnel', url: TUNNEL_URL },
  { kind: 'relay', url: RELAY },
] as const;
const HEAD_START_MS = 1_000;
const TUNNEL_DEADLINE_MS = 15_000;
const request = { method: 'GET', path: '/v1/carriers' } as const;
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15));
const noHistory = () => ({ machineRtt: new MachineRttLog(null) });
const hostsOf = (urls: readonly string[]): string[] => urls.map(url => new URL(url).host);
/** The tunnel is dialled and the relay's head start is armed: only now does firing it by hand start anything. */
const racing = (r: Rig): Promise<void> => until(armed(r.timers, HEAD_START_MS), 'the head start to be armed');
/** `host` was dialled `times` times. */
const dialled = (r: Rig, host: string, times = 1): Promise<void> =>
  until(() => hostsOf(r.network.dialled).filter(one => one === host).length >= times, `${host} to be dialled`);

/** Sockets whose events are held until `release(host)`: a daemon that answers when a test says it does. */
function held(hosts: readonly string[]) {
  const gates = new Map<string, { open: boolean; frames: number; queue: (() => void)[] }>();
  const closed: string[] = [];
  const factory =
    (network: { openSocket: (url: string) => BrowserSocket }) =>
    (url: string): BrowserSocket => {
      const host = new URL(url).host;
      const inner = network.openSocket(url);
      if (!hosts.includes(host)) return inner;
      const gate = gates.get(host) ?? { open: false, frames: 0, queue: [] };
      gates.set(host, gate);
      const run = (fn: () => void): void => (gate.open ? fn() : void gate.queue.push(fn));
      const socket: BrowserSocket = {
        binaryType: inner.binaryType,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: data => inner.send(data),
        close: (code, reason) => {
          closed.push(host);
          inner.close(code, reason);
        },
      };
      inner.onopen = () => run(() => socket.onopen?.());
      inner.onmessage = event => {
        gate.frames += 1;
        run(() => socket.onmessage?.(event));
      };
      inner.onclose = event => run(() => socket.onclose?.(event));
      return socket;
    };
  return {
    factory,
    closed,
    /** The daemon behind `host` has answered, and its first frame waits here for `release`. */
    answered: (host: string): Promise<void> =>
      until(() => (gates.get(host)?.frames ?? 0) > 0, `the first frame of ${host} to be held`),
    release: (host: string): void => {
      const gate = gates.get(host);
      if (gate === undefined) return;
      gate.open = true;
      for (const fn of gate.queue.splice(0)) fn();
    },
  };
}

const carries = (carrier: 'tunnel' | 'relay'): ScriptedHost => ({ kind: 'carries', carrier });

async function open(
  hosts: Record<string, ScriptedHost>,
  preference: CarrierPreference = 'relay',
  chosen = false,
  openSocket?: Parameters<typeof rig>[4],
) {
  const r = await rig(hosts, PUBLISHED, preference, null, openSocket, () => ({ ...noHistory(), chosen: () => chosen }));
  // Each ask is a fresh transport on the same pairing: a new page-session, with the remembered winner kept.
  const ask = async () =>
    (await r.connect())?.request(request).then(
      answer => answer.status,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  return { r, ask };
}

describe('the head start', () => {
  test('is four round trips, at least 250 ms and at most 2 s, and 1 s when nothing is known', () => {
    expect(raceHeadStartMs(undefined)).toBe(1_000);
    expect(raceHeadStartMs(10)).toBe(250);
    expect(raceHeadStartMs(100)).toBe(400);
    expect(raceHeadStartMs(300)).toBe(1_200);
    expect(raceHeadStartMs(2_500)).toBe(2_000);
  });
});

describe('a tunnel that came up after the page opened', () => {
  test('the SAME transport walks it once the page walks again, and not before', async () => {
    let stored: PairedDaemon | undefined;
    const r = await rig(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      [{ kind: 'relay', url: RELAY }],
      'relay',
      null,
      undefined,
      () => ({ ...noHistory(), chosen: () => false, stored: () => stored }),
    );
    const transport = await r.connect();
    const ask = async () => (await transport?.request(request))?.status;
    expect(await ask()).toBe(200);
    stored = { ...r.daemon, carriers: [...PUBLISHED] };
    expect(await ask()).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay', '/v1/carriers relay']);

    r.router.rewalk(r.fx.daemonId);
    expect(await ask()).toBe(200);
    expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers tunnel');
    expect(r.router.choice(r.fx.daemonId)).toMatchObject({ ok: true, method: { kind: 'tunnel' } });
    r.fx.layer.close();
  });

  test('a record of another pairing is never walked for this one', async () => {
    let stored: PairedDaemon | undefined;
    const r = await rig(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      [{ kind: 'relay', url: RELAY }],
      'relay',
      null,
      undefined,
      () => ({ ...noHistory(), chosen: () => false, stored: () => stored }),
    );
    const transport = await r.connect();
    expect((await transport?.request(request))?.status).toBe(200);
    for (const other of [{ deviceId: 'fy_device_other' }, { address: 'https://elsewhere.example.test' }]) {
      stored = { ...r.daemon, ...other, carriers: [...PUBLISHED] };
      r.router.rewalk(r.fx.daemonId);
      expect((await transport?.request(request))?.status).toBe(200);
      expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers relay');
    }
    r.fx.layer.close();
  });
});

describe('while nothing has carried yet', () => {
  test('a walk that is looking is "connecting", which ends with the carrier it finds or with none', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    let told = 0;
    r.router.subscribe(() => (told += 1));
    expect(r.router.connecting(r.fx.daemonId)).toBe(false);
    const pending = ask();
    await racing(r);
    expect(r.router.connecting(r.fx.daemonId)).toBe(true);
    expect(told).toBe(1);
    r.timers.fireExactly(HEAD_START_MS);
    expect(await pending).toBe(200);
    expect(r.router.connecting(r.fx.daemonId)).toBe(false);
    r.fx.layer.close();
    // A session that ended is not a search: nothing is "connecting" while nothing looks.
    r.router.rewalk(r.fx.daemonId);
    expect(r.router.choice(r.fx.daemonId)).toBeUndefined();
    expect(r.router.connecting(r.fx.daemonId)).toBe(false);
  });

  test('a walk closed before it found anything stops being "connecting", and says so', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: { kind: 'silent' } });
    void ask();
    await racing(r);
    expect(r.router.connecting(r.fx.daemonId)).toBe(true);
    r.fx.layer.close();
    r.router.clearDaemon(r.fx.daemonId);
    await pause();
    expect(r.router.connecting(r.fx.daemonId)).toBe(false);
  });
});

describe('a healthy tunnel and a stalled one', () => {
  test('(a) a tunnel that answers before the head start carries, and the relay is never dialled', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') });
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel']);
    expect(r.network.sent.get(RELAY_HOST) ?? []).toEqual([]);
    const choice = r.router.choice(r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'tunnel' }, passedOver: [] });
    expect(choice?.reason).toBe('Connected over Cloudflare tunnel — it answered first when this page opened.');
    // Nothing is held for later: the head start timer firing now would dial nothing.
    r.timers.fireExactly(HEAD_START_MS);
    await pause();
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    r.fx.layer.close();
  });

  test('(b) a stalled tunnel: the relay is dialled at the head start, carries, and the tunnel is named slower — not failed', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    const pending = ask();
    await racing(r);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(HEAD_START_MS);

    r.timers.fireExactly(HEAD_START_MS);
    expect(await pending).toBe(200);

    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    const choice = r.router.choice(r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'relay' } });
    const skips = choice?.ok === true ? choice.passedOver : [];
    expect(skips.map(skip => [skip.method.kind, skip.outraced])).toEqual([['tunnel', true]]);
    expect(choice?.reason).toContain('Cloudflare tunnel was slower (no answer within');
    expect(choice?.reason).toContain('answered first');
    // The Connection card says so in its own words: the winner, and the tunnel under "Passed over" as slower.
    const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice, relayAdvertised: true }));
    expect(html).toContain('Passed over');
    expect(html).toContain('no answer within');
    expect(html).toContain('answered first');
    expect(html).not.toContain('not reachable');
    // It is not an outage: nothing was reported lost, and the tunnel's own 15 s deadline never had to run out.
    expect(skips[0]?.connected).toBeUndefined();
    expect(r.timers.pending.map(timer => timer.ms)).toContain(TUNNEL_DEADLINE_MS);
    r.fx.layer.close();
  });

  test('(c) a tunnel that refuses: the relay is dialled at once, not at the head start', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: { kind: 'dead' }, [RELAY_HOST]: carries('relay') });
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    const choice = r.router.choice(r.fx.daemonId);
    const skips = choice?.ok === true ? choice.passedOver : [];
    expect(skips.map(skip => [skip.method.kind, skip.outraced])).toEqual([['tunnel', undefined]]);
    expect(choice?.reason).toContain('Cloudflare tunnel was not reachable');
    r.fx.layer.close();
  });

  test('both dead: the paired address carries last, as before', async () => {
    const { r, ask } = await open({
      [TUNNEL_HOST]: { kind: 'dead' },
      [RELAY_HOST]: { kind: 'dead' },
      [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' },
    });
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST, DIRECT_HOST]);
    r.fx.layer.close();
  });
});

describe('replay safety: only the leg whose first frame came first speaks', () => {
  test('(d) both legs have a frame in the same tick: exactly one is bound, and the other was sent zero bytes and closed', async () => {
    const gate = held([TUNNEL_HOST, RELAY_HOST]);
    const { r, ask } = await open(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      'relay',
      false,
      network => gate.factory(network),
    );
    const pending = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    await Promise.all([gate.answered(TUNNEL_HOST), gate.answered(RELAY_HOST)]);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);

    // Both daemons answer in one turn: the tunnel's frame is first.
    gate.release(TUNNEL_HOST);
    gate.release(RELAY_HOST);
    expect(await pending).toBe(200);

    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel']);
    expect(r.network.sent.get(RELAY_HOST) ?? []).toEqual([]);
    expect(gate.closed).toContain(RELAY_HOST);
    expect(gate.closed).not.toContain(TUNNEL_HOST);
    const choice = r.router.choice(r.fx.daemonId);
    expect(choice?.reason).toContain('because a relay was slower');
    r.fx.layer.close();
  });

  test('a loser that answers late is ignored: it never reaches the session', async () => {
    const gate = held([TUNNEL_HOST, RELAY_HOST]);
    const { r, ask } = await open(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      'relay',
      false,
      network => gate.factory(network),
    );
    const pending = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    await Promise.all([gate.answered(TUNNEL_HOST), gate.answered(RELAY_HOST)]);
    gate.release(RELAY_HOST);
    gate.release(TUNNEL_HOST);
    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    expect(r.network.sent.get(TUNNEL_HOST) ?? []).toEqual([]);
    r.fx.layer.close();
  });
});

describe('(e) the winner fails before the daemon accepts it', () => {
  test('a tunnel that says ready and then hangs up: the relay is dialled next, never skipped', async () => {
    // An impostor says `ready` (so it wins the race) and ends the socket on the first thing it is sent.
    const { r, ask } = await open({
      [TUNNEL_HOST]: { kind: 'impostor', answer: async () => undefined },
      [RELAY_HOST]: carries('relay'),
    });
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    r.fx.layer.close();
  });

  test('the loser a race closed is dialled next: a relay that won the race and then failed leaves the tunnel to try', async () => {
    const { r, ask } = await open({
      [TUNNEL_HOST]: { kind: 'silent' },
      [RELAY_HOST]: { kind: 'impostor', answer: async () => undefined },
    });
    const pending = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    // The relay won (its `ready`), failed, and the closed tunnel is dialled again: it is still silent, so the walk goes on.
    // Fired sooner, the deadline would end nothing: the second dial would arm its own afterwards and wait for ever.
    await dialled(r, TUNNEL_HOST, 2);
    await until(armed(r.timers, TUNNEL_DEADLINE_MS, 2), "the second tunnel dial's deadline to be armed");
    r.timers.fire(TUNNEL_DEADLINE_MS);
    await pending;
    expect(hostsOf(r.network.dialled).filter(host => host === TUNNEL_HOST).length).toBe(2);
    r.fx.layer.close();
  });
});

describe('(f) a session ended mid-race closes every socket it holds', () => {
  test('clearing the pairing closes the tunnel and the relay, and the request says why', async () => {
    const gate = held([TUNNEL_HOST, RELAY_HOST]);
    const { r, ask } = await open(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      'relay',
      false,
      network => gate.factory(network),
    );
    const pending = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    await dialled(r, RELAY_HOST);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);

    r.router.clearDaemon(r.fx.daemonId);
    expect(String(await pending)).toMatch(/unpaired|re-paired|no longer|cleared/u);
    expect([...gate.closed].sort()).toEqual([RELAY_HOST, TUNNEL_HOST].sort());
    expect(r.network.sent.get(TUNNEL_HOST) ?? []).toEqual([]);
    expect(r.network.sent.get(RELAY_HOST) ?? []).toEqual([]);
    r.fx.layer.close();
  });
});

describe('(g) choices that have nothing to race', () => {
  test('"Tunnel only" never dials the relay, however long the tunnel is silent', async () => {
    const { r, ask } = await open(
      { [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') },
      'tunnel',
      true,
    );
    const pending = ask();
    await until(armed(r.timers, TUNNEL_DEADLINE_MS), "the tunnel's deadline to be armed");
    r.timers.fireExactly(HEAD_START_MS);
    await pause();
    r.timers.fire(TUNNEL_DEADLINE_MS);
    await pending;
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    r.fx.layer.close();
  });

  test('"Relay only" never dials the tunnel', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') }, 'relay', true);
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([RELAY_HOST]);
    r.fx.layer.close();
  });

  test('no tunnel published: the walk is the plain relay, with no race', async () => {
    const r = await rig({ [RELAY_HOST]: carries('relay') }, [{ kind: 'relay', url: RELAY }], 'relay', null, undefined, {
      chosen: () => false,
    });
    const transport = await r.connect();
    expect((await transport?.request(request))?.status).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([RELAY_HOST]);
    r.fx.layer.close();
  });
});

describe('Auto races the tunnel and the relay after direct and WebRTC', () => {
  test('a dead direct address, then a stalled tunnel: the relay wins the race', async () => {
    const { r, ask } = await open(
      { [DIRECT_HOST]: { kind: 'dead' }, [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') },
      'auto',
      true,
    );
    const pending = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    expect(await pending).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    r.fx.layer.close();
  });
});

describe('the remembered winner, within one page (the sticky winner: carrier-sticky-winner.test.ts)', () => {
  test('a remembered relay is tried alone: a dead tunnel does not add its head start to every request', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    const first = ask();
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    expect(await first).toBe(200);
    const dialledBefore = r.network.dialled.length;
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled.slice(dialledBefore))).toEqual([RELAY_HOST]);
    r.fx.layer.close();
  });

  test('a remembered tunnel is tried alone too: the page does not race again while it carries', async () => {
    const { r, ask } = await open({ [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') });
    expect(await ask()).toBe(200);
    const dialledBefore = r.network.dialled.length;
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled.slice(dialledBefore))).toEqual([TUNNEL_HOST]);
    r.fx.layer.close();
  });
});

describe('(h) a full relay in a race that nothing else can win is dialled again, as the relay alone was', () => {
  const FULL = 'too many connections';
  /** A socket the relay refuses as full (`4429`) before it carries anything. */
  const fullSocket = (): BrowserSocket => {
    const socket: BrowserSocket = {
      binaryType: 'blob',
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
      send: () => undefined,
      close: () => undefined,
    };
    setTimeout(() => {
      socket.onopen?.();
      socket.onclose?.({ code: 4429, reason: FULL });
    }, 0);
    return socket;
  };
  /** The relay says `4429` to its first `refusals` dials, then answers; every other host is the scripted network's. */
  const busyRelay =
    (refusals: number, dialled: string[]) =>
    (network: { openSocket: (url: string) => BrowserSocket }) =>
    (url: string): BrowserSocket => {
      dialled.push(new URL(url).host);
      if (new URL(url).host === RELAY_HOST && dialled.filter(host => host === RELAY_HOST).length <= refusals)
        return fullSocket();
      return network.openSocket(url);
    };

  test('a dead tunnel and a relay that answers 4429 three times, then accepts: it connects on the relay', async () => {
    const dialled: string[] = [];
    const r = await rig(
      { [TUNNEL_HOST]: { kind: 'dead' }, [RELAY_HOST]: carries('relay'), [DIRECT_HOST]: { kind: 'dead' } },
      PUBLISHED,
      'relay',
      null,
      busyRelay(3, dialled),
      (_fx, _network, timers) => ({ ...noHistory(), chosen: () => false, ...promptBusyRetries(timers) }),
    );
    const answer = await (await r.connect())?.request(request);
    expect(answer?.status).toBe(200);
    expect(dialled.filter(host => host === RELAY_HOST)).toHaveLength(4);
    expect(dialled).not.toContain(DIRECT_HOST);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    // Only the leg that carried was ever written to: the refused dials sent nothing, the tunnel never opened.
    expect(r.network.sent.get(TUNNEL_HOST) ?? []).toEqual([]);
    r.fx.layer.close();
  });

  test('a relay that stays full is dialled as many times as "Relay only" dials it, then the walk goes on', async () => {
    const dialled: string[] = [];
    const r = await rig(
      { [TUNNEL_HOST]: { kind: 'dead' }, [RELAY_HOST]: carries('relay'), [DIRECT_HOST]: { kind: 'dead' } },
      PUBLISHED,
      'relay',
      null,
      busyRelay(Number.MAX_SAFE_INTEGER, dialled),
      (_fx, _network, timers) => ({ ...noHistory(), chosen: () => false, ...promptBusyRetries(timers) }),
    );
    const failed = await (await r.connect())?.request(request).then(
      () => 'answered',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(failed).not.toBe('answered');
    expect(dialled.filter(host => host === RELAY_HOST)).toHaveLength(1 + BUSY_RETRIES_MAX);
    r.fx.layer.close();
  });

  test('a full relay while the tunnel can still win is not dialled again: the tunnel carries', async () => {
    const dialled: string[] = [];
    const gate = held([TUNNEL_HOST]);
    const r = await rig(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      PUBLISHED,
      'relay',
      null,
      network => {
        const inner = busyRelay(Number.MAX_SAFE_INTEGER, dialled)(network);
        return url => (new URL(url).host === TUNNEL_HOST ? gate.factory(network)(url) : inner(url));
      },
      (_fx, _network, timers) => ({ ...noHistory(), chosen: () => false, ...promptBusyRetries(timers) }),
    );
    const pending = (await r.connect())?.request(request);
    await racing(r);
    r.timers.fireExactly(HEAD_START_MS);
    await pause();
    gate.release(TUNNEL_HOST);
    expect((await pending)?.status).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel']);
    expect(dialled.filter(host => host === RELAY_HOST)).toHaveLength(1);
    r.fx.layer.close();
  });
});

describe('(i) a winner that says ready and then goes silent', () => {
  test('the session waits out the tunnel deadline, then exactly one fresh relay session carries the request', async () => {
    const gate = held([TUNNEL_HOST]);
    const { r, ask } = await open(
      {
        // Says `ready` (so it wins the race), then neither answers nor hangs up.
        [TUNNEL_HOST]: { kind: 'impostor', answer: () => new Promise<Uint8Array | undefined>(() => undefined) },
        [RELAY_HOST]: carries('relay'),
      },
      'relay',
      false,
      network => gate.factory(network),
    );
    const pending = ask();
    await gate.answered(TUNNEL_HOST);
    gate.release(TUNNEL_HOST);
    await pause();
    // The tunnel won the race and holds the session; the relay was never dialled, and the request has no answer yet.
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    expect(gate.closed).not.toContain(TUNNEL_HOST);

    r.timers.fireExactly(TUNNEL_DEADLINE_MS);
    expect(await pending).toBe(200);

    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, RELAY_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    expect(gate.closed).toContain(TUNNEL_HOST);
    r.fx.layer.close();
  });
});
