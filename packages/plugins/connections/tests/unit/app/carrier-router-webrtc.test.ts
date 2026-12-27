/**
 * WebRTC in the browser's carrier walk (`docs/relay-protocol.md` §16): the router dials it through a dialer, signals the
 * offer through an introducer, falls back to the relay with the dial's own sentence, passes it over untried where the
 * browser has no dialer, and never replays a write on a new path (R677, R685, R686).
 *
 * Ported from v4's `pwa/tests/unit/relay-carrier-preference.test.ts` ("the reason a faster carrier is not carrying"),
 * onto the 5.0 walk: the real shell `connector`, sealed sessions and the real kernel session layer. The dialer is scripted
 * at its own seam (`WebRtcDialer.dial`), and its channel is a socket to a scripted host that opens a real kernel link
 * on the `webrtc` carrier, so a session really runs over it.
 */
import { describe, expect, test } from 'bun:test';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { KEEPALIVE_DEADLINE_MS, LIVENESS_CHECK_DEADLINE_MS } from '../../../app/carriers/carrier-socket.ts';
import { ABSENT_BELIEVED_MS } from '../../../app/carriers/router.ts';
import { reconnectDelayMs } from '../../../app/lib/connection-health.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';
import { type Behaviour, PEER_HOST, scriptedDialer } from '../../support/scripted-dialer.ts';

const DIRECT_HOST = 'laptop.example.test';
const RELAY = 'wss://relay.example';
const RELAY_HOST = new URL(RELAY).host;
const TUNNEL = { kind: 'tunnel', url: 'https://k3x9.tunnels.example.com' };
const TUNNEL_HOST = new URL(TUNNEL.url).host;

interface Scenario {
  readonly hosts: Record<string, ScriptedHost>;
  readonly behaviour?: Behaviour;
  readonly preference?: 'auto' | 'webrtc' | 'relay';
  readonly published?: readonly unknown[];
  /** The introducer, or `false` for none; absent is a working one. */
  readonly introduce?: false | ((path: string) => Promise<Response>);
  readonly noDialer?: boolean;
  readonly now?: () => number;
}

async function webrtcWalk(scenario: Scenario) {
  const holder: { script?: ReturnType<typeof scriptedDialer> } = {};
  const request = scenario.introduce === false ? undefined : (scenario.introduce ?? (async () => new Response('{}')));
  const r = await rig(
    scenario.hosts,
    scenario.published ?? [],
    scenario.preference ?? 'webrtc',
    null,
    undefined,
    (_fx, network, timers) => {
      if (scenario.noDialer === true) return {};
      holder.script = scriptedDialer(network, timers, scenario.behaviour ?? 'carries');
      return {
        ...(scenario.now === undefined ? {} : { now: scenario.now }),
        webrtc: holder.script.dialer,
        introduce: () => request,
      };
    },
  );
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  return { r, transport, script: holder.script };
}

describe('R677 WebRTC through the dialer', () => {
  test('R677 a session runs over the data channel the dialer opened, signalled through the introducer', async () => {
    const introduced: string[] = [];
    const w = await webrtcWalk({
      hosts: { [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' } },
      behaviour: 'needs-introducer',
      introduce: async path => {
        introduced.push(path);
        return new Response('{}');
      },
    });

    const answer = await w.transport.request({ method: 'GET', path: '/v1/projects' });

    expect(answer.status).toBe(200);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects webrtc']);
    expect(w.script?.attempts).toHaveLength(1);
    expect(w.script?.attempts[0]?.daemon.daemonId).toBe(w.r.fx.daemonId);
    // Signalling rides what the router was given to introduce with, nothing else.
    expect(introduced).toEqual(['/v1/webrtc/offer']);
    expect(w.r.router.choice(w.r.fx.daemonId)).toMatchObject({ ok: true, method: { kind: 'webrtc' } });
    w.r.fx.layer.close();
  });

  test('R677 with no channel in time the walk falls back to the relay and keeps WebRTC’s own sentence', async () => {
    const w = await webrtcWalk({
      hosts: { [DIRECT_HOST]: { kind: 'dead' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      behaviour: 'fails',
      preference: 'auto',
      published: [{ kind: 'relay', url: RELAY }],
    });

    await w.transport.request({ method: 'GET', path: '/v1/projects' });

    const choice = w.r.router.choice(w.r.fx.daemonId);
    if (choice?.ok !== true) throw new Error('the relay did not carry the request');
    const missed = choice.passedOver.find(skip => skip.method.kind === 'webrtc');
    expect(choice.method.kind).toBe('relay');
    expect(missed?.untried).toBeUndefined();
    expect(choice.fallbackReason).toBe(missed?.detail);
    expect(choice.fallbackReason).toContain('no direct path found in 8 s');
    w.r.fx.layer.close();
  });

  test('R677 a direct carrier that wins outranks WebRTC and has no fallback reason', async () => {
    const w = await webrtcWalk({
      hosts: { [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' } },
      behaviour: 'fails',
      preference: 'auto',
    });

    await w.transport.request({ method: 'GET', path: '/v1/projects' });

    const choice = w.r.router.choice(w.r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'direct' } });
    expect(choice?.ok === true ? choice.fallbackReason : 'not ok').toBeUndefined();
    expect(w.script?.attempts).toHaveLength(0);
    w.r.fx.layer.close();
  });

  test('R677 with no introducer holding the machine the dial fails with the sentence that says so', async () => {
    const w = await webrtcWalk({
      hosts: { [DIRECT_HOST]: { kind: 'dead' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      behaviour: 'needs-introducer',
      preference: 'auto',
      published: [{ kind: 'relay', url: RELAY }],
      introduce: false,
    });

    await w.transport.request({ method: 'GET', path: '/v1/projects' });

    const choice = w.r.router.choice(w.r.fx.daemonId);
    expect(choice?.ok === true ? choice.fallbackReason : undefined).toContain(
      'no carrier can introduce WebRTC to this machine',
    );
    w.r.fx.layer.close();
  });

  test('a new guess about the line asks a held session for life with its own time, never with the short check', async () => {
    const w = await webrtcWalk({ hosts: { [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' } } });
    await w.transport.request({ method: 'GET', path: '/v1/projects' });
    const armed = (tell: () => void): readonly number[] => {
      const before = w.r.timers.pending.length;
      tell();
      return w.r.timers.pending.slice(before).map(timer => timer.ms);
    };

    expect(armed(() => w.r.router.askForLife())).toEqual([KEEPALIVE_DEADLINE_MS]);
    expect(armed(() => w.r.router.checkLiveness())).toEqual([LIVENESS_CHECK_DEADLINE_MS]);
    w.r.fx.layer.close();
  });

  test('R677 an unpair or a new preference closes the daemon’s peer connection', async () => {
    const w = await webrtcWalk({ hosts: { [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' } } });
    await w.transport.request({ method: 'GET', path: '/v1/projects' });

    w.r.router.rewalk(w.r.fx.daemonId);
    w.r.router.clearDaemon(w.r.fx.daemonId);

    expect(w.script?.released).toEqual([w.r.fx.daemonId, w.r.fx.daemonId]);
    w.r.fx.layer.close();
  });

  test('R677 the leg is abandoned, and the dial told to stop, when its deadline passes before a channel opens', async () => {
    // A dial that never resolves: the leg's own deadline ends it and aborts what the dial was waiting on.
    const w = await webrtcWalk({
      hosts: { [DIRECT_HOST]: { kind: 'dead' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      preference: 'auto',
      published: [{ kind: 'relay', url: RELAY }],
      introduce: () => new Promise<Response>(() => undefined),
      behaviour: 'needs-introducer',
    });

    const pending = w.transport.request({ method: 'GET', path: '/v1/projects' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(w.script?.attempts).toHaveLength(1);
    expect(w.script?.attempts[0]?.signal.aborted).toBe(false);
    // The deadline is the largest armed timer: gathering cap + ICE deadline + handshake.
    w.r.timers.fire(15_000);
    const answer = await pending;

    expect(answer.status).toBe(200);
    expect(w.script?.attempts[0]?.signal.aborted).toBe(true);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects relay']);
    w.r.fx.layer.close();
  });
});

describe('a relay that has just said the machine is away', () => {
  test('is not asked a second time by the same walk: the offer and the relay leg share one arrival', async () => {
    let now = 1_000;
    let arrivals = 0;
    const hosts: Record<string, ScriptedHost> = {
      [DIRECT_HOST]: { kind: 'dead' },
      [RELAY_HOST]: { kind: 'absent', code: 4404 },
      [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' },
    };
    const lane: { offer?: (path: string) => Promise<Response> } = {};
    const r = await rig(
      hosts,
      [{ kind: 'relay', url: RELAY }],
      'auto',
      null,
      network => url => {
        if (new URL(url).host === RELAY_HOST) arrivals += 1;
        return network.openSocket(url);
      },
      (_fx, network, timers) => ({
        now: () => now,
        webrtc: scriptedDialer(network, timers, 'needs-introducer').dialer,
        introduce: () => async path => await (lane.offer?.(path) ?? Promise.reject(new Error('no lane'))),
      }),
    );
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    // The offer is a real request of its own: a session on the control lane, over the same relay.
    lane.offer = async path =>
      new Response(null, { status: (await transport.request({ method: 'POST', path })).status });
    const ask = () =>
      transport.request({ method: 'GET', path: '/v1/projects' }).then(
        answer => answer.status,
        (error: Error) => error.message,
      );

    expect(await ask()).toContain('no daemon holds this rendezvous (4404)');
    expect(arrivals).toBe(1);

    // The answer is old by the first retry of the outage, which really asks: the machine may be back.
    expect(ABSENT_BELIEVED_MS).toBeLessThan(reconnectDelayMs(0, 0));
    now += ABSENT_BELIEVED_MS;
    hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay' };
    expect(await ask()).toBe(200);
    r.fx.layer.close();
  });
});

describe('a WebRTC offer that got no answer', () => {
  /** A machine that is away: nothing carries, and the offer (which rides the same carriers) gets no answer. */
  const away = async (
    preference: 'auto' | 'webrtc',
    published: readonly unknown[] = [{ kind: 'relay', url: RELAY }],
  ) => {
    const hosts: Record<string, ScriptedHost> = {
      [DIRECT_HOST]: { kind: 'dead' },
      [RELAY_HOST]: { kind: 'absent', code: 4404 },
      [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' },
    };
    const machine = { back: false };
    let offers = 0;
    // A second passes before every question: a relay's last "no daemon here" is always old.
    const clock = { at: 0 };
    const w = await webrtcWalk({
      now: () => clock.at,
      hosts,
      behaviour: 'needs-introducer',
      preference,
      published,
      introduce: async () => {
        offers += 1;
        if (!machine.back) throw new Error('the connection was lost');
        return new Response('{}');
      },
    });
    const ask = (transport = w.transport) => {
      clock.at += 1_000;
      return transport.request({ method: 'GET', path: '/v1/projects' }).then(
        answer => answer.status,
        () => 'no answer',
      );
    };
    const comesBack = () => {
      machine.back = true;
      hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay' };
    };
    const goesAway = () => {
      machine.back = false;
    };
    const relayDies = () => {
      hosts[RELAY_HOST] = { kind: 'dead' };
    };
    /** One more session of the page, as a stream or another lane opens one. */
    const another = async () => {
      const next = await w.r.connect();
      if (next === undefined) throw new Error('no transport');
      return await ask(next);
    };
    return { ...w, hosts, clock, ask, another, comesBack, goesAway, relayDies, offers: () => offers };
  };

  test('is not sent again under Auto until the machine is reached: each one would cost the relay a second arrival', async () => {
    const w = await away('auto');
    expect(await w.ask()).toBe('no answer');
    expect(w.offers()).toBe(1);
    for (let i = 0; i < 3; i += 1) expect(await w.ask()).toBe('no answer');
    expect(w.offers()).toBe(1);

    w.comesBack();
    expect(await w.ask()).toBe(200);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects relay']);
    expect(w.offers()).toBe(1);

    // Reached. That relay stood in for a WebRTC nobody tried, so it is not what the page chose: the next session offers.
    expect(await w.another()).toBe(200);
    expect(w.offers()).toBe(2);
    expect(await w.another()).toBe(200);
    expect(carriedOver(w.r.fx).slice(1)).toEqual(['/v1/projects webrtc', '/v1/projects webrtc']);
    const choice = w.r.router.choice(w.r.fx.daemonId);
    expect(choice?.ok === true && choice.method.kind).toBe('webrtc');
    w.r.fx.layer.close();
  });

  test('with a tunnel published too, a relay that is back first is not the page’s either', async () => {
    const w = await away('auto', [{ kind: 'relay', url: RELAY }, TUNNEL]);
    w.hosts[TUNNEL_HOST] = { kind: 'dead' };
    expect(await w.ask()).toBe('no answer');
    w.comesBack();
    expect(await w.ask()).toBe(200);
    expect(await w.another()).toBe(200);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects relay', '/v1/projects webrtc']);
    w.r.fx.layer.close();
  });

  test('a tunnel that carried is kept: it has room for every page, and nothing is gained by moving', async () => {
    const w = await away('auto', [{ kind: 'relay', url: RELAY }, TUNNEL]);
    w.hosts[TUNNEL_HOST] = { kind: 'dead' };
    expect(await w.ask()).toBe('no answer');
    w.comesBack();
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    expect(await w.ask()).toBe(200);
    expect(await w.another()).toBe(200);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects tunnel', '/v1/projects tunnel']);
    expect(w.offers()).toBe(1);
    w.r.fx.layer.close();
  });

  test('where WebRTC is tried again and finds no path, the relay is the page’s winner and is dialled first from then on', async () => {
    const w = await away('auto');
    expect(await w.ask()).toBe('no answer');
    w.comesBack();
    w.hosts[PEER_HOST] = { kind: 'dead' };
    expect(await w.ask()).toBe(200);
    expect(await w.another()).toBe(200);
    expect(w.offers()).toBe(2);
    expect(await w.another()).toBe(200);
    expect(w.offers()).toBe(2);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects relay', '/v1/projects relay', '/v1/projects relay']);
    w.r.fx.layer.close();
  });

  test('an offer lost while other sessions are alive is repeated half a minute later: the machine was not away', async () => {
    const w = await away('auto');
    expect(await w.ask()).toBe('no answer');
    w.comesBack();
    expect(await w.ask()).toBe(200);
    // The offer finds no place at a full relay, though a session to the machine is alive.
    w.goesAway();
    expect(await w.another()).toBe(200);
    expect(w.offers()).toBe(2);
    // No session inside the half minute asks again, however many get in, one on the control lane included.
    for (let i = 0; i < 3; i += 1) {
      expect(await w.another()).toBe(200);
      const transport = await w.r.connect();
      await transport?.request({ method: 'POST', path: '/v1/webrtc/offer' });
      expect(w.offers()).toBe(2);
    }

    w.comesBack();
    w.clock.at += 30_000;
    expect(await w.another()).toBe(200);
    expect(w.offers()).toBe(3);
    expect(carriedOver(w.r.fx).at(-1)).toBe('/v1/projects webrtc');
    w.r.fx.layer.close();
  });

  test('that was called off is no silence of the machine: Auto offers again', async () => {
    const w = await away('auto');
    expect(await w.ask()).toBe('no answer');
    w.comesBack();
    expect(await w.ask()).toBe(200);
    // A later offer over the request the dialer kept, given up by this browser before the machine answered.
    const kept = w.script?.attempts[0]?.request;
    if (kept === undefined) throw new Error('no offer was made');
    w.goesAway();
    await kept('/v1/webrtc/offer', { method: 'POST', signal: AbortSignal.abort() }).catch(() => undefined);
    w.comesBack();
    w.relayDies();
    const next = await w.r.connect();
    if (next === undefined) throw new Error('no transport');
    expect(await w.ask(next)).toBe(200);
    expect(carriedOver(w.r.fx).at(-1)).toBe('/v1/projects webrtc');
    w.r.fx.layer.close();
  });

  test('is sent every time under "WebRTC only": it is the only way back', async () => {
    const w = await away('webrtc');
    for (let i = 0; i < 3; i += 1) expect(await w.ask()).toBe('no answer');
    expect(w.offers()).toBe(3);
    w.comesBack();
    expect(await w.ask()).toBe(200);
    expect(carriedOver(w.r.fx)).toEqual(['/v1/projects webrtc']);
    w.r.fx.layer.close();
  });
});

describe('R686 an untried WebRTC is no fallback reason', () => {
  test('R686 a build with no dialer passes WebRTC over untried, says so, and gives no reason to the relay that won', async () => {
    const w = await webrtcWalk({
      hosts: { [DIRECT_HOST]: { kind: 'dead' }, [RELAY_HOST]: { kind: 'carries', carrier: 'relay' } },
      preference: 'auto',
      published: [{ kind: 'relay', url: RELAY }],
      noDialer: true,
    });

    await w.transport.request({ method: 'GET', path: '/v1/projects' });

    const choice = w.r.router.choice(w.r.fx.daemonId);
    if (choice?.ok !== true) throw new Error('the relay did not carry the request');
    expect(choice.passedOver.some(skip => skip.method.kind === 'webrtc' && skip.untried === true)).toBe(true);
    expect(choice.fallbackReason).toBeUndefined();
    w.r.fx.layer.close();
  });

  test('R686 "WebRTC only" in a build with no dialer carries nothing and says why', async () => {
    const w = await webrtcWalk({ hosts: {}, noDialer: true });

    const failure = await w.transport.request({ method: 'GET', path: '/v1/projects' }).catch((error: unknown) => error);

    expect((failure as Error).message).toContain('isn’t available in this build yet');
    w.r.fx.layer.close();
  });
});

describe('R685 no ICE restart: reads are re-sent, writes never blind', () => {
  test('R685 a channel that dies under a pending write is not replayed: the reader re-sends its read, over a path negotiated afresh', async () => {
    const w = await webrtcWalk({ hosts: { [PEER_HOST]: { kind: 'carries', carrier: 'webrtc' } } });
    await w.transport.request({ method: 'GET', path: '/v1/first' });
    const route = w.r.fx.route;
    let lostReads = 0;
    w.r.fx.route = request => {
      // Only the FIRST read waits forever: the one sent again after the channel dies is answered.
      if (request.path === '/v1/lost-read') lostReads += 1;
      return request.method === 'PUT' || (request.path === '/v1/lost-read' && lostReads === 1)
        ? new Promise(() => undefined)
        : route(request);
    };

    // The channel dies while a read and a write wait for the daemon's answer.
    const read = w.transport.request({ method: 'GET', path: '/v1/lost-read' }).catch((error: unknown) => error);
    const write = w.transport
      .request({ method: 'PUT', path: '/v1/example', body: { enabled: true } })
      .catch((error: unknown) => error);
    await new Promise(resolve => setTimeout(resolve, 20));
    for (const channel of w.script?.channels ?? []) channel.close(1011, 'peer lost');
    const failures = await Promise.all([read, write]);
    w.r.fx.route = route;

    // The transport sent the read again by itself (once); nothing sent the write again.
    expect(failures[0]).toMatchObject({ status: 200 });
    expect(failures[1]).toBeInstanceOf(Error);
    expect(w.r.fx.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
    expect(w.r.fx.requests.filter(request => request.path === '/v1/lost-read')).toHaveLength(2);
    // Every dial after the loss negotiated a connection of its own through the dialer: no path is restarted in place.
    expect(w.script?.attempts.length).toBeGreaterThanOrEqual(2);
    w.r.fx.layer.close();
  });

  test('R685 the WebRTC carrier never restarts ICE: a dead connection is dropped and the next dial negotiates afresh', async () => {
    const source = await Bun.file(new URL('../../../app/lib/webrtc-carrier.ts', import.meta.url)).text();
    const code = source
      .split('\n')
      .filter(line => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/*'))
      .join('\n');
    expect(code).not.toMatch(/restartIce|iceRestart/u);
  });
});
