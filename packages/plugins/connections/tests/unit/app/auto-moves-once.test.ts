/**
 * Auto opens on the way that answers first and moves off the relay ONCE (`docs/relay-protocol.md` §15, "Auto moves once"):
 * through the shell's connector, sealed sessions, the router and the real kernel session layer. The network, the timers, the
 * clock and the peer-to-peer dialer are scripted.
 */
import { describe, expect, test } from 'bun:test';
import type { ScriptedHost } from '../../support/browser-network.ts';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { FELL_AGAIN_MS, LOOK_AGAIN_MS, SETTLE_MS } from '../../../app/carriers/ascent.ts';
import { KEEPALIVE_INTERVAL_MS } from '../../../app/carriers/carrier-socket.ts';
import { BETTER_WAY_ANSWERS_MS, STRAGGLERS_MS } from '../../../app/carriers/router.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { cryptoSteps } from '../../support/crypto-steps.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';
import { PEER_HOST, scriptedDialer } from '../../support/scripted-dialer.ts';

const DIRECT_HOST = 'laptop.example.test';
const RELAY = 'wss://relay.example';
const RELAY_HOST = new URL(RELAY).host;
const TUNNEL = { kind: 'tunnel', url: 'https://k3x9.tunnels.example.com' };
const TUNNEL_HOST = new URL(TUNNEL.url).host;

/** Until nothing is sealed, opened or signed any more, at both ends: never a time, which a busy computer needs more of. */
const quiet = cryptoSteps();
const settle = (): Promise<void> => quiet(12);

/** A page under Auto on a machine that only the relay reaches at first; the peer-to-peer path is there unless `peer` says no. */
async function page(
  options: {
    readonly peer?: ScriptedHost;
    readonly tunnel?: ScriptedHost;
    readonly offers?: () => Promise<Response>;
    /** How long the relay's last ping took. */
    readonly relayMs?: number;
    /** Nothing chosen for the machine (the default), or `relay`: Relay only, chosen by hand. Absent: Auto, chosen. */
    readonly setting?: 'nothing chosen' | 'relay only';
  } = {},
) {
  const clock = { at: 1_000 };
  const screen = { seen: true };
  const chosen: { preference: CarrierPreference } = { preference: options.setting === undefined ? 'auto' : 'relay' };
  const hosts: Record<string, ScriptedHost> = {
    [DIRECT_HOST]: { kind: 'dead' },
    [RELAY_HOST]: { kind: 'carries', carrier: 'relay', pongs: true },
    [PEER_HOST]: options.peer ?? { kind: 'carries', carrier: 'webrtc', pongs: true },
    ...(options.tunnel === undefined ? {} : { [TUNNEL_HOST]: options.tunnel }),
  };
  /** Open sockets, per host. */
  const open: { host: string; socket: BrowserSocket; closed: boolean }[] = [];
  const holder: { script?: ReturnType<typeof scriptedDialer> } = {};
  let offers = 0;
  const r = await rig(
    hosts,
    [{ kind: 'relay', url: RELAY }, ...(options.tunnel === undefined ? [] : [TUNNEL])],
    () => chosen.preference,
    null,
    network => url => {
      const socket = network.openSocket(url);
      const one = { host: new URL(url).host, socket, closed: false };
      const close = socket.close.bind(socket);
      socket.close = (code, reason) => {
        one.closed = true;
        close(code, reason);
      };
      // Closed by the other end too.
      let onclose: BrowserSocket['onclose'] = null;
      Object.defineProperty(socket, 'onclose', {
        get: () => (event: { readonly code: number; readonly reason: string }) => {
          one.closed = true;
          onclose?.(event);
        },
        set: (listener: BrowserSocket['onclose']) => {
          onclose = listener;
        },
      });
      open.push(one);
      return socket;
    },
    (_fx, network, timers) => {
      holder.script = scriptedDialer(network, timers, 'needs-introducer');
      return {
        // A store tells a machine nobody chose for from a Relay only chosen by hand (`chosen`); absent, every preference counts as chosen.
        ...(options.setting === 'nothing chosen' ? { chosen: () => false } : {}),
        now: () => clock.at,
        seen: () => screen.seen,
        ...(options.relayMs === undefined
          ? {}
          : { machineRtt: { last: () => options.relayMs, record: () => undefined } }),
        webrtc: holder.script.dialer,
        introduce: () => async () => {
          offers += 1;
          return (await options.offers?.()) ?? new Response('{}');
        },
      };
    },
  );
  r.fx.acceptStreams();
  /** What the connection was called, each time that changed. */
  const names: string[] = [];
  r.router.subscribe(() => {
    const choice = r.router.choice(r.fx.daemonId);
    const name = choice?.ok === true ? choice.method.kind : 'none';
    // Before the first session there is nothing to name.
    if (names.at(-1) !== name && (names.length > 0 || name !== 'none')) names.push(name);
  });
  const transport = await r.connect();
  if (transport === undefined || holder.script === undefined) throw new Error('no transport');
  const ask = async (path = '/v1/projects', method = 'GET') => (await transport.request({ method, path })).status;
  /** `ms` pass, and every timer armed for exactly that long runs. */
  const passes = async (ms: number): Promise<void> => {
    clock.at += ms;
    r.timers.fireExactly(ms);
    await settle();
  };
  const stream = (moves: boolean) => {
    const seen: string[] = [];
    const socket = transport.socket('/v1/events', {
      ...(moves ? { moves: true as const } : {}),
      onOpen: () => seen.push('open'),
      onFrame: () => undefined,
      onClose: (_reason, code) => seen.push(`closed ${code ?? ''}`.trim()),
    });
    return { seen, socket };
  };
  const held = (host: string) => open.filter(one => one.host === host && !one.closed).length;
  const dialled = (host: string) => open.filter(one => one.host === host).length;
  return {
    r,
    hosts,
    now: () => clock.at,
    /** A host that answers a ping after `ms`, or after what `ms` says when it is asked. */
    answersIn: (carrier: 'relay' | 'tunnel' | 'webrtc', ms: number | (() => number)): ScriptedHost => ({
      kind: 'carries',
      carrier,
      pongs: true,
      onPing: () => {
        clock.at += typeof ms === 'number' ? ms : ms();
      },
    }),
    screen,
    chosen,
    names,
    transport,
    script: holder.script,
    ask,
    passes,
    stream,
    held,
    dialled,
    offers: () => offers,
    reason: () => {
      const choice = r.router.choice(r.fx.daemonId);
      return choice?.ok === true ? choice.fallbackReason : undefined;
    },
  };
}

describe('nothing chosen is Auto: it opens as it always did and then moves once', () => {
  test('a machine nobody chose for is carried by the relay first, then by WebRTC, and the relay is let go', async () => {
    const p = await page({ setting: 'nothing chosen' });
    expect(await p.ask()).toBe(200);
    await settle();
    for (let i = 0; i < 2; i += 1) expect(await p.ask()).toBe(200);

    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects relay', '/v1/projects webrtc', '/v1/projects webrtc']);
    expect(p.names).toEqual(['relay', 'webrtc']);
    expect([p.held(RELAY_HOST), p.dialled(RELAY_HOST)]).toEqual([0, 1]);
    p.r.fx.layer.close();
  });

  test('a Relay only chosen by hand never moves, whatever answers: nothing is offered and the relay keeps carrying', async () => {
    const p = await page({ setting: 'relay only' });
    expect(await p.ask()).toBe(200);
    await settle();
    await p.passes(LOOK_AGAIN_MS[0]);
    for (let i = 0; i < 2; i += 1) expect(await p.ask()).toBe(200);

    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects relay', '/v1/projects relay', '/v1/projects relay']);
    expect(p.names).toEqual(['relay']);
    expect(p.offers()).toBe(0);
    p.r.fx.layer.close();
  });
});

describe('Auto opens on the relay and moves to WebRTC once', () => {
  test('nobody waits for WebRTC: the first request is answered over the relay, the next ones over WebRTC, and the relay is let go', async () => {
    const p = await page();
    expect(await p.ask()).toBe(200);
    await settle();
    for (let i = 0; i < 3; i += 1) expect(await p.ask()).toBe(200);

    expect(carriedOver(p.r.fx)).toEqual([
      '/v1/projects relay',
      '/v1/projects webrtc',
      '/v1/projects webrtc',
      '/v1/projects webrtc',
    ]);
    expect(p.names).toEqual(['relay', 'webrtc']);
    expect(p.offers()).toBe(1);
    expect([p.held(RELAY_HOST), p.dialled(RELAY_HOST)]).toEqual([0, 1]);
    p.r.fx.layer.close();
  });

  test('what is under way when the page moves is answered where it was sent, once, and only then the relay is let go', async () => {
    const p = await page({ peer: { kind: 'dead' } });
    expect(await p.ask()).toBe(200);
    await settle();
    const answer = Promise.withResolvers<void>();
    const { route } = p.r.fx;
    p.r.fx.route = async request => {
      if (request.path === '/v1/send') await answer.promise;
      return await route(request);
    };
    const sending = p.ask('/v1/send', 'POST');
    await settle();

    p.hosts[PEER_HOST] = { kind: 'carries', carrier: 'webrtc', pongs: true };
    await p.passes(LOOK_AGAIN_MS[0]);
    expect(await p.ask()).toBe(200);
    expect(p.held(RELAY_HOST)).toBe(1);

    answer.resolve();
    expect(await sending).toBe(200);
    await settle();
    expect(p.held(RELAY_HOST)).toBe(0);
    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects relay', '/v1/send relay', '/v1/projects webrtc']);
    p.r.fx.layer.close();
  });

  test('a stream that can be taken up again goes along without an end; one that cannot stays where it is until it ends', async () => {
    const p = await page({ peer: { kind: 'dead' } });
    expect(await p.ask()).toBe(200);
    const [chat, terminal] = [p.stream(true), p.stream(false)];
    await settle();
    expect([chat.seen, terminal.seen]).toEqual([['open'], ['open']]);

    p.hosts[PEER_HOST] = { kind: 'carries', carrier: 'webrtc', pongs: true };
    await p.passes(LOOK_AGAIN_MS[0]);

    expect([chat.seen, terminal.seen]).toEqual([['open', 'open'], ['open']]);
    expect(p.held(RELAY_HOST)).toBe(1);
    // Asked once more to follow, it still stays.
    await p.passes(STRAGGLERS_MS);
    expect([chat.seen, terminal.seen]).toEqual([['open', 'open'], ['open']]);
    terminal.socket.close();
    await settle();
    expect(p.held(RELAY_HOST)).toBe(0);
    p.r.fx.layer.close();
  });

  test('a path that opens and does not answer a ping is no better way: the page stays, and says why', async () => {
    const p = await page({ peer: { kind: 'carries', carrier: 'webrtc' } });
    expect(await p.ask()).toBe(200);
    await settle();
    await p.passes(BETTER_WAY_ANSWERS_MS);
    expect(await p.ask()).toBe(200);

    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects relay', '/v1/projects relay']);
    expect(p.names).toEqual(['relay']);
    expect(p.reason()).toBe('the peer-to-peer connection opened and the machine did not answer on it');
    expect(p.script.released).toEqual([p.r.fx.daemonId]);
    p.r.fx.layer.close();
  });

  test('where WebRTC finds no path the page is quiet: one offer, however many sessions it opens', async () => {
    const p = await page({
      offers: async () => {
        throw new Error('no direct path found in 8 s');
      },
    });
    expect(await p.ask()).toBe(200);
    await settle();
    for (let i = 0; i < 4; i += 1) {
      const next = await p.r.connect();
      expect((await next?.request({ method: 'GET', path: '/v1/projects' }))?.status).toBe(200);
    }
    expect(p.offers()).toBe(1);
    expect(p.names).toEqual(['relay']);
    expect(p.reason()).toBe('no direct path found in 8 s');
    p.r.fx.layer.close();
  });

  test('WebRTC falls: the relay carries at once, dialled first, and it is not tried again at once', async () => {
    const p = await page();
    expect(await p.ask()).toBe(200);
    await settle();
    expect(await p.ask()).toBe(200);
    const direct = p.dialled(DIRECT_HOST);

    p.script.peer.up = false;
    for (const channel of p.script.channels) channel.close(1011, 'peer lost');
    p.hosts[PEER_HOST] = { kind: 'dead' };
    await settle();
    expect(await p.ask()).toBe(200);
    await settle();

    expect(carriedOver(p.r.fx).at(-1)).toBe('/v1/projects relay');
    expect(p.names.filter(name => name !== 'none')).toEqual(['relay', 'webrtc', 'relay']);
    expect(p.dialled(DIRECT_HOST)).toBe(direct);
    expect(p.offers()).toBe(1);
    p.r.fx.layer.close();
  });
});

describe('Auto on a line that becomes very slow after the move', () => {
  /** A page on WebRTC with an open chat and a terminal there. */
  const moved = async () => {
    const p = await page({ peer: { kind: 'dead' } });
    /** Every ping of one round is answered at the same moment. */
    let answeredAt = 0;
    const round = async (ms: number, wait = KEEPALIVE_INTERVAL_MS): Promise<void> => {
      answeredAt = p.now() + wait + ms;
      await p.passes(wait);
    };
    expect(await p.ask()).toBe(200);
    await settle();
    p.hosts[PEER_HOST] = p.answersIn('webrtc', () => Math.max(0, answeredAt - p.now()));
    await p.passes(LOOK_AGAIN_MS[0]);
    expect(await p.ask()).toBe(200);
    const [chat, terminal] = [p.stream(true), p.stream(false)];
    await settle();
    expect([p.names, p.held(RELAY_HOST)]).toEqual([['relay', 'webrtc'], 0]);
    return { ...p, chat, terminal, round };
  };

  test('the page goes back to the relay while WebRTC still carries: nothing is cut, and what cannot move stays', async () => {
    const p = await moved();
    const released = p.script.released.length;
    await p.round(3_000);
    expect(p.names).toEqual(['relay', 'webrtc']);
    await p.round(3_000);

    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc', 'relay']);
    expect(carriedOver(p.r.fx).at(-1)).toBe('/v1/projects relay');
    // The chat opened anew without an end; the terminal is where it was, and the only one left there.
    expect([p.chat.seen, p.terminal.seen]).toEqual([['open', 'open'], ['open']]);
    expect(p.script.released).toHaveLength(released);

    // The next look meets the same slow line: the page stays, and the terminal keeps its connection.
    await p.round(3_000, FELL_AGAIN_MS[0]);
    expect(p.names).toEqual(['relay', 'webrtc', 'relay']);
    expect(p.reason()).toContain('too slowly to move to');
    expect(p.terminal.seen).toEqual(['open']);
    expect(p.script.released).toHaveLength(released);
    // Only its end lets go of the connection.
    p.terminal.socket.close();
    await settle();
    expect(p.script.released).toHaveLength(released + 1);
    p.r.fx.layer.close();
  });

  test('an upload under way is answered where it was sent, once, and only then the connection is let go', async () => {
    const p = await moved();
    p.terminal.socket.close();
    const answer = Promise.withResolvers<void>();
    const { route } = p.r.fx;
    p.r.fx.route = async request => {
      if (request.path === '/v1/send') await answer.promise;
      return await route(request);
    };
    const uploading = p.ask('/v1/send', 'POST');
    await settle();
    const released = p.script.released.length;
    await p.round(3_000);
    await p.round(3_000);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc', 'relay']);
    expect(p.script.released).toHaveLength(released);

    answer.resolve();
    expect(await uploading).toBe(200);
    await settle();
    expect(p.script.released).toHaveLength(released + 1);
    expect(carriedOver(p.r.fx).filter(line => line.startsWith('/v1/send'))).toEqual(['/v1/send webrtc']);
    p.r.fx.layer.close();
  });

  test('where the relay does not answer nothing changes, and it is asked again half a minute later', async () => {
    const p = await moved();
    p.hosts[RELAY_HOST] = { kind: 'dead' };
    const asked = p.dialled(RELAY_HOST);
    for (let round = 0; round < 4; round += 1) await p.round(3_000);
    expect(await p.ask()).toBe(200);
    expect(p.dialled(RELAY_HOST)).toBe(asked + 1);
    expect(p.names).toEqual(['relay', 'webrtc']);
    expect([p.chat.seen, p.terminal.seen]).toEqual([['open'], ['open']]);

    p.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', pongs: true };
    for (let round = 0; round < 6; round += 1) await p.round(3_000);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc', 'relay']);
    p.r.fx.layer.close();
  });

  test('a relay that is slower still is no way back', async () => {
    const p = await moved();
    p.hosts[RELAY_HOST] = p.answersIn('relay', 9_000);
    for (let round = 0; round < 3; round += 1) await p.round(3_000);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc']);
    p.r.fx.layer.close();
  });

  test('a large upload fills the line: its slow answers are no slow line', async () => {
    const p = await moved();
    p.script.peer.busy = true;
    for (let round = 0; round < 6; round += 1) await p.round(6_000);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc']);
    expect(p.held(RELAY_HOST)).toBe(0);

    // The same answers with nothing in the way are one.
    p.script.peer.busy = false;
    for (let round = 0; round < 2; round += 1) await p.round(6_000);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc', 'relay']);
    p.r.fx.layer.close();
  });

  test('one late answer moves nothing', async () => {
    const p = await moved();
    for (const ms of [3_000, 100, 3_000, 100]) await p.round(ms);
    expect(p.names).toEqual(['relay', 'webrtc']);
    expect(p.held(RELAY_HOST)).toBe(0);
    p.r.fx.layer.close();
  });
});

describe('Auto with a tunnel published', () => {
  test('a page that opened on the relay goes to the tunnel, and no offer is made', async () => {
    const p = await page({ tunnel: { kind: 'dead' } });
    // The race: the tunnel is dead, so the relay wins it.
    expect(await p.ask()).toBe(200);
    await settle();
    // Its look found the tunnel still dead, and WebRTC instead: this machine's better way.
    expect(p.offers()).toBe(1);
    p.r.fx.layer.close();

    const q = await page({ tunnel: { kind: 'dead' }, peer: { kind: 'dead' } });
    expect(await q.ask()).toBe(200);
    await settle();
    q.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel', pongs: true };
    const offers = q.offers();
    await q.passes(LOOK_AGAIN_MS[0]);
    expect(await q.ask()).toBe(200);
    expect(carriedOver(q.r.fx)).toEqual(['/v1/projects relay', '/v1/projects tunnel']);
    expect(q.names).toEqual(['relay', 'tunnel']);
    expect(q.offers()).toBe(offers);
    expect(q.held(RELAY_HOST)).toBe(0);
    q.r.fx.layer.close();
  });

  test('a way that answers clearly slower than the relay is no better one: the page stays, says why, and moves to one that is not', async () => {
    const p = await page({ tunnel: { kind: 'dead' }, peer: { kind: 'dead' }, relayMs: 200 });
    expect(await p.ask()).toBe(200);
    await settle();
    p.hosts[TUNNEL_HOST] = p.answersIn('tunnel', 3_000);
    p.hosts[PEER_HOST] = p.answersIn('webrtc', 401);
    await p.passes(LOOK_AGAIN_MS[0]);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay']);
    expect(p.reason()).toContain('too slowly to move to');
    expect(p.held(TUNNEL_HOST)).toBe(0);

    // A little slower is no reason to stay on a relay.
    p.hosts[PEER_HOST] = p.answersIn('webrtc', 400);
    await p.passes(LOOK_AGAIN_MS[1] ?? 0);
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['relay', 'webrtc']);
    p.r.fx.layer.close();
  });

  test('a way whose own answer takes seconds is never moved to, however slow the relay is, and a quick one beside a slow relay is', async () => {
    for (const relayMs of [2_000, undefined]) {
      const p = await page({ peer: { kind: 'dead' }, ...(relayMs === undefined ? {} : { relayMs }) });
      expect(await p.ask()).toBe(200);
      await settle();
      p.hosts[PEER_HOST] = p.answersIn('webrtc', 2_000);
      await p.passes(LOOK_AGAIN_MS[0]);
      expect(await p.ask()).toBe(200);
      expect(p.names).toEqual(['relay']);
      expect(p.reason()).toContain('too slowly to move to');
      expect(carriedOver(p.r.fx).filter(line => line.endsWith('webrtc'))).toEqual([]);

      p.hosts[PEER_HOST] = p.answersIn('webrtc', 200);
      await p.passes(LOOK_AGAIN_MS[1] ?? 0);
      expect(await p.ask()).toBe(200);
      expect(p.names).toEqual(['relay', 'webrtc']);
      p.r.fx.layer.close();
    }
  });

  test('a page on a living tunnel looks for nothing', async () => {
    const p = await page({ tunnel: { kind: 'carries', carrier: 'tunnel', pongs: true } });
    expect(await p.ask()).toBe(200);
    await settle();
    expect(await p.ask()).toBe(200);
    expect(p.names).toEqual(['tunnel']);
    expect([p.offers(), p.dialled(RELAY_HOST), p.dialled(TUNNEL_HOST)]).toEqual([0, 0, 1]);
    p.r.fx.layer.close();
  });
});

describe('who looks for a better way, and when', () => {
  test('a page in the background asks for nothing, and looks when somebody looks at it', async () => {
    const p = await page();
    p.screen.seen = false;
    expect(await p.ask()).toBe(200);
    await settle();
    expect(p.offers()).toBe(0);

    p.screen.seen = true;
    p.r.router.shown();
    await settle();
    expect(p.offers()).toBe(0);
    await p.passes(SETTLE_MS);
    expect(p.offers()).toBe(1);
    expect(await p.ask()).toBe(200);
    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects relay', '/v1/projects webrtc']);
    p.r.fx.layer.close();
  });

  test('another network starts it over: WebRTC of the old one is over, and a new one is looked for', async () => {
    const p = await page({ peer: { kind: 'dead' } });
    expect(await p.ask()).toBe(200);
    await settle();
    expect(p.offers()).toBe(1);

    p.hosts[PEER_HOST] = { kind: 'carries', carrier: 'webrtc', pongs: true };
    p.r.router.networkChanged();
    await p.passes(SETTLE_MS);
    expect(p.offers()).toBe(2);
    expect(await p.ask()).toBe(200);
    expect(carriedOver(p.r.fx).at(-1)).toBe('/v1/projects webrtc');
    p.r.fx.layer.close();
  });

  test('only Auto looks: "Relay only" stays, and a choice changed during a look decides it', async () => {
    const p = await page();
    p.chosen.preference = 'relay';
    expect(await p.ask()).toBe(200);
    await settle();
    expect(p.offers()).toBe(0);
    p.r.fx.layer.close();

    const gate = Promise.withResolvers<Response>();
    const q = await page({ offers: () => gate.promise });
    expect(await q.ask()).toBe(200);
    await settle();
    q.chosen.preference = 'relay';
    q.r.router.rewalk(q.r.fx.daemonId);
    gate.resolve(new Response('{}'));
    await settle();
    expect(await q.ask()).toBe(200);
    expect(carriedOver(q.r.fx)).toEqual(['/v1/projects relay', '/v1/projects relay']);
    q.r.fx.layer.close();
  });
});
