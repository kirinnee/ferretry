/**
 * ONE CARRIER PER MACHINE PER PAGE (`docs/relay-protocol.md` §15, "The race"; `app/carriers/router.ts`).
 *
 * Where a published tunnel is followed by a relay (the unchosen default, and Auto) the FIRST race on a page decides the
 * winner, and every later walk for that machine on that page dials that winner alone. The winner is forgotten only
 * when it FAILS (a leg that cannot open, or fails before the daemon accepts), when the preference changes, when the
 * pairing is cleared, or when the page reloads. A session that is merely cut is not a failure, and a redial of the
 * same carrier that works is not a reason to race again. Real kernel session layer, scripted network, hand-fired timers.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActiveCarrierCard } from '../../../app/features/carrier/active-carrier-card.tsx';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { RELAY_SESSION_DEADLINE_MS } from '../../../app/carriers/carrier-socket.ts';
import { RACE_JOIN_CAP_MS, raceHeadStartMs } from '../../../app/carriers/router.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { MachineRttLog } from '../../../app/lib/machine-rtt.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { carriedOver, promptRedials, rig } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const RELAY = 'wss://relay.example';
const OTHER_RELAY = 'wss://relay-two.example';
const TUNNEL_URL = 'https://abc.tunnel.example';
const DIRECT_HOST = new URL(DIRECT).host;
const RELAY_HOST = new URL(RELAY).host;
const OTHER_RELAY_HOST = new URL(OTHER_RELAY).host;
const TUNNEL_HOST = new URL(TUNNEL_URL).host;
const PUBLISHED = [
  { kind: 'tunnel', url: TUNNEL_URL },
  { kind: 'relay', url: RELAY },
] as const;
const HEAD_START_MS = 1_000;
/** Once a session has answered a ping the machine's round trip is known (0 ms on the test clock): the floor of the head start. */
const KNOWN_HEAD_START_MS = 250;
const request = { method: 'GET', path: '/v1/carriers' } as const;
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15));
const hostsOf = (urls: readonly string[]): string[] => urls.map(url => new URL(url).host);
/** How many head-start timers are armed: a walk that runs a race arms one, and a timer an earlier race left stays counted. */
const headStarts = (r: { readonly timers: { readonly pending: readonly { readonly ms: number }[] } }): number =>
  r.timers.pending.filter(timer => timer.ms === HEAD_START_MS || timer.ms === KNOWN_HEAD_START_MS).length;
const carries = (carrier: 'tunnel' | 'relay' | 'direct'): ScriptedHost => ({ kind: 'carries', carrier });

/** Sockets whose events are held until `release(host)`, and held again by `hold(host)`: a daemon that answers when a test says. */
function gated(hosts: readonly string[]) {
  const gates = new Map<string, { open: boolean; queue: (() => void)[] }>();
  const sockets: BrowserSocket[] = [];
  const gateOf = (host: string) => {
    const gate = gates.get(host) ?? { open: false, queue: [] };
    gates.set(host, gate);
    return gate;
  };
  const factory =
    (network: { openSocket: (url: string) => BrowserSocket }) =>
    (url: string): BrowserSocket => {
      const host = new URL(url).host;
      const inner = network.openSocket(url);
      sockets.push(inner);
      if (!hosts.includes(host)) return inner;
      const gate = gateOf(host);
      const run = (fn: () => void): void => (gate.open ? fn() : void gate.queue.push(fn));
      const socket: BrowserSocket = {
        binaryType: inner.binaryType,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: data => inner.send(data),
        close: (code, reason) => inner.close(code, reason),
      };
      inner.onopen = () => run(() => socket.onopen?.());
      inner.onmessage = event => run(() => socket.onmessage?.(event));
      inner.onclose = event => run(() => socket.onclose?.(event));
      return socket;
    };
  return {
    factory,
    release: (host: string): void => {
      const gate = gateOf(host);
      gate.open = true;
      for (const fn of gate.queue.splice(0)) fn();
    },
    hold: (host: string): void => {
      gateOf(host).open = false;
    },
    /** The browser's side of every socket this page opened is cut under it (a network blip, Cloudflare's edge). */
    cutAll: (): void => {
      for (const socket of sockets) socket.close(1006, 'cut');
    },
  };
}

async function page(
  hosts: Record<string, ScriptedHost>,
  options: {
    readonly preference?: CarrierPreference;
    readonly chosen?: boolean;
    readonly published?: readonly unknown[];
    readonly openSocket?: Parameters<typeof rig>[4];
  } = {},
) {
  const r = await rig(
    hosts,
    options.published ?? PUBLISHED,
    options.preference ?? 'relay',
    null,
    options.openSocket,
    (_fx, _network, timers) => ({
      ...promptRedials(timers),
      machineRtt: new MachineRttLog(null),
      chosen: () => options.chosen ?? false,
      clockTime: () => '5:12 PM',
    }),
  );
  // Each ask is a fresh session on the same page (the same router), the way another panel or a reconnect is.
  const ask = async (target = r.daemon) =>
    (await r.connect(target))?.request(request).then(
      answer => answer.status,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  const reason = (): string | undefined => r.router.choice(r.fx.daemonId)?.reason;
  return { r, ask, reason, hosts };
}

describe('the first race decides, and every later walk on the page uses that winner alone', () => {
  test('a second walk lands on the same carrier even though its own race would have gone the other way', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);

    // The tunnel is slow now: a new race would have handed this walk to the relay once the head start passed.
    gate.hold(TUNNEL_HOST);
    const second = ask();
    await pause();
    r.timers.fireExactly(KNOWN_HEAD_START_MS);
    await pause();
    gate.release(TUNNEL_HOST);

    expect(await second).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel', '/v1/carriers tunnel']);
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, TUNNEL_HOST]);
    expect(r.network.sent.get(RELAY_HOST) ?? []).toEqual([]);
    r.fx.layer.close();
  });

  test('walks that start together share one race: one carrier, the loser dialled once and sent nothing', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask, reason } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    const first = ask();
    const second = ask();
    const third = ask();
    await pause();
    r.timers.fireExactly(HEAD_START_MS);
    expect([await first, await second, await third]).toEqual([200, 200, 200]);

    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay', '/v1/carriers relay', '/v1/carriers relay']);
    // One tunnel dial (the race's lead) and three relay dials (the race's follower, then two walks that joined it).
    // ...and the page's first look for a better way, made once the relay carries (nothing chosen moves once, like Auto).
    expect(hostsOf(r.network.dialled).filter(host => host === TUNNEL_HOST)).toHaveLength(2);
    expect(hostsOf(r.network.dialled).filter(host => host === RELAY_HOST)).toHaveLength(3);
    expect(reason()).toContain('Cloudflare tunnel was slower (no answer within');
    r.fx.layer.close();
  });

  test('Auto: the walk that found the tunnel after a dead direct address does not try the direct address again', async () => {
    const { r, ask } = await page(
      { [DIRECT_HOST]: { kind: 'dead' }, [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        preference: 'auto',
        chosen: true,
        published: [{ kind: 'direct', url: DIRECT }, ...PUBLISHED],
      },
    );
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled)).toEqual([DIRECT_HOST, TUNNEL_HOST]);
    const before = r.network.dialled.length;
    const startsBefore = headStarts(r);

    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled.slice(before))).toEqual([TUNNEL_HOST]);
    expect(headStarts(r)).toBe(startsBefore);
    r.fx.layer.close();
  });

  test('Auto: a direct frame followed by a close before acceptance still continues into the tunnel/relay race', async () => {
    // Arrange: direct sends the rendezvous ready frame, then closes on the first handshake frame.
    const tunnelDialled = Promise.withResolvers<void>();
    const { r, ask } = await page(
      {
        [DIRECT_HOST]: { kind: 'carries', carrier: 'direct', dropAfterFrames: 1 },
        [TUNNEL_HOST]: { kind: 'silent' },
        [RELAY_HOST]: carries('relay'),
      },
      {
        preference: 'auto',
        chosen: true,
        published: [{ kind: 'direct', url: DIRECT }, ...PUBLISHED],
        openSocket: network => url => {
          const socket = network.openSocket(url);
          if (new URL(url).host === TUNNEL_HOST) tunnelDialled.resolve();
          return socket;
        },
      },
    );
    try {
      // Act: the shell opens a replacement session on the same walk after the unsent direct close.
      const actual = ask();
      await Promise.race([tunnelDialled.promise, actual]);

      // Assert: the continued walk races, and the healthy relay carries without a join-cap timeout.
      expect(hostsOf(r.network.dialled)).toEqual([DIRECT_HOST, TUNNEL_HOST]);
      r.timers.fireExactly(HEAD_START_MS);
      expect(await actual).toBe(200);
      // The last one is Auto's look at the tunnel beside the relay that carries.
      expect(hostsOf(r.network.dialled)).toEqual([DIRECT_HOST, TUNNEL_HOST, RELAY_HOST, TUNNEL_HOST]);
      expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
      expect(r.network.records(DIRECT_HOST)).toEqual([]);
    } finally {
      r.fx.layer.close();
    }
  });

  test('a walk that waited on a race that never ended stops waiting, and races on its own', async () => {
    const { r, ask } = await page({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: { kind: 'silent' } });
    const first = ask();
    const second = ask();
    await pause();
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(RACE_JOIN_CAP_MS);

    r.timers.fireExactly(RACE_JOIN_CAP_MS);
    await pause();
    expect(hostsOf(r.network.dialled).filter(host => host === TUNNEL_HOST)).toHaveLength(2);
    void first;
    void second;
    r.fx.layer.close();
  });
});

describe('a cut is not a failure', () => {
  test('a tunnel session that is cut, then dialled again and carried, does not start a race', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);
    gate.cutAll();
    await pause();
    const before = r.network.dialled.length;
    const startsBefore = headStarts(r);

    expect(await ask()).toBe(200);

    expect(hostsOf(r.network.dialled.slice(before))).toEqual([TUNNEL_HOST]);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel', '/v1/carriers tunnel']);
    expect(headStarts(r)).toBe(startsBefore);
    expect(r.router.choice(r.fx.daemonId)).toMatchObject({ ok: true, method: { kind: 'tunnel' } });
    r.fx.layer.close();
  });
});

describe('a winner that fails is replaced once, and the new winner sticks', () => {
  test('the tunnel stops answering: the relay carries, the panel says so, and the next walk dials the relay alone', async () => {
    const { r, ask, reason, hosts } = await page({ [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') });
    expect(await ask()).toBe(200);
    expect(reason()).toBe('Connected over Cloudflare tunnel — it answered first when this page opened.');

    hosts[TUNNEL_HOST] = { kind: 'dead' };
    expect(await ask()).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers tunnel', '/v1/carriers relay']);
    expect(reason()).toBe(
      'Connected over a relay — Cloudflare tunnel stopped answering at 5:12 PM, so this page switched.',
    );
    const html = renderToStaticMarkup(
      createElement(ActiveCarrierCard, { choice: r.router.choice(r.fx.daemonId), relayAdvertised: true }),
    );
    expect(html).toContain('stopped answering at 5:12 PM, so this page switched.');

    // The tunnel is back, but the page has a winner: the relay is dialled alone, with no race.
    hosts[TUNNEL_HOST] = carries('tunnel');
    const before = r.network.dialled.length;
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled.slice(before))).toEqual([RELAY_HOST]);
    expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers relay');
    expect(reason()).toBe(
      'Connected over a relay — Cloudflare tunnel stopped answering at 5:12 PM, so this page switched.',
    );
    r.fx.layer.close();
  });

  test('a relay winner that fails hands the page to the tunnel', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask, reason, hosts } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    const first = ask();
    await pause();
    r.timers.fireExactly(HEAD_START_MS);
    expect(await first).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);
    expect(reason()).toContain('Cloudflare tunnel was slower');

    hosts[RELAY_HOST] = { kind: 'dead' };
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);
    expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers tunnel');
    expect(reason()).toBe(
      'Connected over Cloudflare tunnel — a relay stopped answering at 5:12 PM, so this page switched.',
    );
    r.fx.layer.close();
  });

  test('nothing carries: the winner is forgotten, and the next walk races again', async () => {
    const { r, ask, hosts } = await page({ [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') });
    expect(await ask()).toBe(200);
    hosts[TUNNEL_HOST] = { kind: 'dead' };
    hosts[RELAY_HOST] = { kind: 'dead' };
    expect(await ask()).not.toBe(200);

    hosts[TUNNEL_HOST] = carries('tunnel');
    hosts[RELAY_HOST] = carries('relay');
    const before = r.network.dialled.length;
    expect(await ask()).toBe(200);
    expect(hostsOf(r.network.dialled.slice(before))).toEqual([TUNNEL_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(HEAD_START_MS);
    r.fx.layer.close();
  });
});

describe('what forgets the winner', () => {
  test('a changed preference: the next walk races again', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);

    r.router.rewalk(r.fx.daemonId);
    gate.hold(TUNNEL_HOST);
    const next = ask();
    await pause();
    r.timers.fireExactly(KNOWN_HEAD_START_MS);
    expect(await next).toBe(200);
    expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers relay');
    r.fx.layer.close();
  });

  test('a cleared pairing: the next walk races again', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        openSocket: network => gate.factory(network),
      },
    );
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);

    r.router.clearDaemon(r.fx.daemonId);
    gate.hold(TUNNEL_HOST);
    const next = ask();
    await pause();
    r.timers.fireExactly(KNOWN_HEAD_START_MS);
    expect(await next).toBe(200);
    expect(carriedOver(r.fx).at(-1)).toBe('/v1/carriers relay');
    r.fx.layer.close();
  });

  test('a republish that no longer names the winner: the next walk races again', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay'), [OTHER_RELAY_HOST]: carries('relay') },
      { openSocket: network => gate.factory(network) },
    );
    const first = ask();
    await pause();
    r.timers.fireExactly(HEAD_START_MS);
    expect(await first).toBe(200);
    expect(carriedOver(r.fx)).toEqual(['/v1/carriers relay']);

    const moved = {
      ...r.daemon,
      carriers: [
        { kind: 'tunnel', url: TUNNEL_URL },
        { kind: 'relay', url: OTHER_RELAY },
      ],
    };
    const before = r.network.dialled.length;
    const next = ask(moved);
    await pause();
    // The relay the page was on is gone from the set, so the tunnel is dialled again with a race.
    expect(hostsOf(r.network.dialled.slice(before))[0]).toBe(TUNNEL_HOST);
    r.timers.fireExactly(KNOWN_HEAD_START_MS);
    expect(await next).toBe(200);
    r.fx.layer.close();
  });

  test('a republish that still names the winner keeps it', async () => {
    const gate = gated([TUNNEL_HOST]);
    const { r, ask } = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay'), [OTHER_RELAY_HOST]: carries('relay') },
      { openSocket: network => gate.factory(network) },
    );
    gate.release(TUNNEL_HOST);
    expect(await ask()).toBe(200);
    const moved = {
      ...r.daemon,
      carriers: [
        { kind: 'tunnel', url: TUNNEL_URL },
        { kind: 'relay', url: OTHER_RELAY },
      ],
    };
    const before = r.network.dialled.length;
    expect(await ask(moved)).toBe(200);
    expect(hostsOf(r.network.dialled.slice(before))).toEqual([TUNNEL_HOST]);
    r.fx.layer.close();
  });
});

describe('choices that have nothing to race are unchanged', () => {
  test('"Tunnel only" and "Relay only" dial their carrier alone every time', async () => {
    const tunnelOnly = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        preference: 'tunnel',
        chosen: true,
      },
    );
    expect(await tunnelOnly.ask()).toBe(200);
    expect(await tunnelOnly.ask()).toBe(200);
    expect(hostsOf(tunnelOnly.r.network.dialled)).toEqual([TUNNEL_HOST, TUNNEL_HOST]);
    tunnelOnly.r.fx.layer.close();

    const relayOnly = await page(
      { [TUNNEL_HOST]: carries('tunnel'), [RELAY_HOST]: carries('relay') },
      {
        preference: 'relay',
        chosen: true,
      },
    );
    expect(await relayOnly.ask()).toBe(200);
    expect(await relayOnly.ask()).toBe(200);
    expect(hostsOf(relayOnly.r.network.dialled)).toEqual([RELAY_HOST, RELAY_HOST]);
    relayOnly.r.fx.layer.close();
  });
});

describe('a race that ends undecided lets the walks behind it go at once', () => {
  test('the lead session is closed mid-race: the waiting walk races now, not after the join cap', async () => {
    const { r } = await page({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    const streams = await r.connect();
    const requests = await r.connect();
    // The first walk is a stream (a terminal, a feed); the shell leaves it before the race has an answer.
    const lead = streams?.socket('/v1/carriers/stream', { onFrame: () => undefined, onClose: () => undefined });
    await pause();
    const second = requests?.request(request).then(
      answer => answer.status,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await pause();
    // One race is running; the second walk waits on it.
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
    expect(r.timers.pending.map(timer => timer.ms)).toContain(RACE_JOIN_CAP_MS);

    lead?.close();
    await pause();
    // The walk behind it did not wait out the cap: it is the race now, on its own tunnel dial.
    expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, TUNNEL_HOST]);
    r.timers.fireExactly(HEAD_START_MS);
    expect(await second).toBe(200);
    r.fx.layer.close();
  });
});

describe('an ended walk cannot become the next race lead', () => {
  test('the lead and its first waiter close in the same tick: the third walk races at once', async () => {
    // Arrange: one race, a waiting stream, then a waiting request.
    const { r } = await page({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    const streams = await r.connect();
    const requests = await r.connect();
    const events = { onFrame: () => undefined, onClose: () => undefined };
    const lead = streams?.socket('/v1/carriers/stream', events);
    await pause();
    const waiter = streams?.socket('/v1/carriers/stream', events);
    const third = requests?.request(request).then(
      answer => answer.status,
      () => undefined,
    );
    await pause();
    try {
      expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
      expect(r.timers.pending.filter(timer => timer.ms === RACE_JOIN_CAP_MS)).toHaveLength(2);

      // Act: both ended hooks run before either waiting walk resumes.
      lead?.close();
      waiter?.close();
      await pause();

      // Assert: the ended waiter cannot strand the request behind a race nobody will dial.
      expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST, TUNNEL_HOST]);
      r.timers.fireExactly(HEAD_START_MS);
      expect(await third).toBe(200);
    } finally {
      lead?.close();
      waiter?.close();
      r.fx.layer.close();
    }
  });

  test('a session closes while the join checks the sticky winner: the next walk races at once', async () => {
    // Arrange: start a socket directly so no session handshake adds microtasks to the join.
    const { r, ask } = await page({ [TUNNEL_HOST]: { kind: 'silent' }, [RELAY_HOST]: carries('relay') });
    const lead = r.router.dial(r.daemon)({
      onBinary: () => undefined,
      onText: () => undefined,
      onClose: () => undefined,
    });
    try {
      // Act: candidates has checked the sticky winner; joinRace is awaiting its own check.
      await Promise.resolve();
      lead.close(1000, 'the browser closed this session');
      await pause();
      expect(r.network.dialled).toEqual([]);
      const next = ask();
      await pause();

      // Assert: the ended socket did not leave an orphaned flight for the next walk to join.
      expect(hostsOf(r.network.dialled)).toEqual([TUNNEL_HOST]);
      expect(r.timers.pending.filter(timer => timer.ms === RACE_JOIN_CAP_MS)).toHaveLength(0);
      r.timers.fireExactly(HEAD_START_MS);
      expect(await next).toBe(200);
    } finally {
      lead.close(1000, 'the browser closed this session');
      r.fx.layer.close();
    }
  });
});

describe('the join cap outlasts the longest race', () => {
  test('is longer than the longest head start plus the relay leg’s own deadline', () => {
    expect(RACE_JOIN_CAP_MS).toBeGreaterThan(raceHeadStartMs(Number.MAX_SAFE_INTEGER) + RELAY_SESSION_DEADLINE_MS);
  });
});
