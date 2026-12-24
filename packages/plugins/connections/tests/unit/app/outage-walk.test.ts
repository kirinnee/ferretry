/**
 * One walk at a time asks for a machine that is away (`app/carriers/outage-gate.ts`), through the real shell transport, the
 * real router and the real connection model: what each kind of session does when the one that dials is closed, hangs, is
 * refused for a reason of its own, or gets in.
 */
import { describe, expect, test } from 'bun:test';
import { DAEMON_REPLACED_CLOSE_CODE, RELAY_CLOSE_CODES, type PairedDaemon } from '@ferretry/app';
import { jsonResponse } from '@ferretry/kernel/contract';
import { LIVENESS_CHECK_DEADLINE_MS, RELAY_SESSION_DEADLINE_MS } from '../../../app/carriers/carrier-socket.ts';
import {
  STREAM_LEADS_AFTER_MS,
  TUNNEL_TRY_EVERY_MS,
  TURN_KEPT_MS,
  TURN_LASTS_MS,
} from '../../../app/carriers/outage-gate.ts';
import { raceHeadStartMs } from '../../../app/carriers/router.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { ATTEMPT_LASTS_MS, DaemonConnectionHealth, reconnectDelayMs } from '../../../app/lib/connection-health.ts';
import { PLACE_HELD_MS, REFUSED_REDIAL_MS, REFUSED_REDIALS_MAX } from '../../../app/carriers/proving-places.ts';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { DIRECT_ACCEPT_CAP_MS } from '../../../app/lib/keepalive-timing.ts';
import { cryptoSteps } from '../../support/crypto-steps.ts';
import { carriedOver, promptBusyRetries, rig } from '../../support/router-rig.ts';
import { PEER_HOST, scriptedDialer } from '../../support/scripted-dialer.ts';

const RELAY = { kind: 'relay', url: 'wss://relay.example' };
const RELAY_HOST = 'relay.example';
const TUNNEL_URL = 'https://k3x9.tunnels.example.com';
const TUNNEL_HOST = 'k3x9.tunnels.example.com';
const DIRECT_HOST = 'laptop.example.test';
const FIRST_RETRY_MS = reconnectDelayMs(0, 0);

const cryptoQuiet = cryptoSteps();
const settle = (): Promise<void> => cryptoQuiet(40);

/** A page whose machine is away: the outage is known, and the loop's own read asks through the page's transport. */
async function away(
  options: {
    preference?: CarrierPreference | 'default';
    carriers?: readonly unknown[];
    read?: boolean;
    /** Nothing has been asked yet, so nobody knows that the machine is away. */
    unknown?: boolean;
    /** The browser has WebRTC, and this is what its offers meet. */
    offers?: () => Promise<Response>;
  } = {},
) {
  let now = 1_000;
  const absent: ScriptedHost = { kind: 'absent', code: 4404 };
  const hosts: Record<string, ScriptedHost> = { [DIRECT_HOST]: { kind: 'dead' }, [RELAY_HOST]: absent };
  const dialled: string[] = [];
  const sockets: BrowserSocket[] = [];
  const closed = new Set<BrowserSocket>();
  /** What each dial of a host meets, where one fate for all is not enough. */
  const scripts: Record<string, () => ScriptedHost> = {};
  /** What the page counts: the drops it books, and the carriers its live figures name. */
  const booked = { drops: [] as string[], figures: new Set<string>() };
  const page: { read?: () => Promise<unknown>; health?: DaemonConnectionHealth } = {};
  const r = await rig(
    hosts,
    options.carriers ?? [RELAY],
    options.preference === undefined || options.preference === 'default' ? 'relay' : options.preference,
    null,
    network => url => {
      const { host } = new URL(url);
      dialled.push(host);
      const next = scripts[host]?.();
      if (next !== undefined) hosts[host] = next;
      const socket = network.openSocket(url);
      const close = socket.close.bind(socket);
      socket.close = (code, reason) => {
        closed.add(socket);
        close(code, reason);
      };
      sockets.push(socket);
      return socket;
    },
    (_fx, network, timers) => {
      /** Its channels are sockets of the page too, but no dial of a carrier. */
      const peers = {
        openSocket: (url: string) => {
          const socket = network.openSocket(url);
          sockets.push(socket);
          return socket;
        },
      };
      const health = new DaemonConnectionHealth(
        {
          now: () => now,
          random: () => 0,
          isOnline: () => true,
          schedule: (run, ms) => {
            let live = true;
            timers.after(ms, () => {
              if (live) run();
            });
            return () => {
              live = false;
            };
          },
        },
        async () => await (options.read === false ? undefined : page.read?.()),
      );
      page.health = health;
      return {
        // None of a busy link's waits is the 3 s of a look at the tunnel, which stays in hand.
        ...promptBusyRetries(timers, 0.6),
        chosen: () => options.preference !== 'default',
        now: () => now,
        health,
        outages: health,
        drops: { dropped: (_id, kind) => void booked.drops.push(kind), reconnected: () => undefined },
        stats: {
          pinged: (_id, kind) => void booked.figures.add(kind),
          ponged: (_id, kind) => void booked.figures.add(kind),
          carried: (_id, kind) => void booked.figures.add(kind),
        },
        ...(options.offers === undefined ? {} : { webrtc: scriptedDialer(peers, timers, 'needs-introducer').dialer }),
        introduce: () => async (path: string) => {
          if (options.offers !== undefined) return await options.offers();
          const answer = await transport.request({ method: 'GET', path });
          return new Response(JSON.stringify(answer.body), { status: answer.status });
        },
      };
    },
  );
  r.fx.acceptStreams();
  const opened = await r.connect();
  if (opened === undefined || page.health === undefined) throw new Error('no transport');
  const transport = opened;
  const ask = (method = 'GET') =>
    transport.request({ method, path: '/v1/projects' }).then(
      answer => String(answer.status),
      (error: Error) => error.message,
    );
  page.read = async () => (await transport.request({ method: 'GET', path: '/v1/carriers' })).status === 200;
  const stream = (path: string) => {
    const seen: string[] = [];
    const socket = transport.socket(path, {
      onOpen: () => seen.push('open'),
      onFrame: () => undefined,
      onClose: (_reason, code) => seen.push(`closed ${code ?? ''}`.trim()),
    });
    return { seen, close: () => socket.close() };
  };
  /** The time passes and every timer armed for exactly `ms` runs. */
  const passes = async (ms: number): Promise<void> => {
    now += ms;
    r.timers.fireExactly(ms);
    await settle();
  };
  const first = options.unknown === true ? '' : await ask();
  dialled.length = 0;
  return {
    r,
    hosts,
    dialled,
    sockets,
    /** The sockets opened from the `from`-th on that the page still holds. */
    held: (from: number) => sockets.slice(from).filter(socket => !closed.has(socket)).length,
    answers: (host: string, script: () => ScriptedHost) => {
      scripts[host] = script;
    },
    booked,
    ask,
    stream,
    passes,
    first,
    health: page.health,
    pass: (ms: number) => (now += ms),
  };
}
const back = (w: Awaited<ReturnType<typeof away>>): void => {
  w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay' };
};

describe('while the machine is away', () => {
  test('streams wait undialled; when one session gets in, all of them open at that moment', async () => {
    const w = await away();
    const streams = ['/v1/bus', '/v1/events', '/v1/draft'].map(path => w.stream(path));
    await settle();
    expect(w.dialled).toEqual([]);

    back(w);
    await w.passes(FIRST_RETRY_MS);

    expect(streams.map(stream => stream.seen)).toEqual([['open'], ['open'], ['open']]);
    expect(w.dialled.filter(host => host === RELAY_HOST)).toHaveLength(4);
    w.r.fx.layer.close();
  });

  test('the person leaves the chat whose stream is dialling: another session takes the turn, in the same attempt', async () => {
    const w = await away({ read: false });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const left = w.stream('/v1/events');
    const kept = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(w.dialled.filter(host => host === RELAY_HOST)).toHaveLength(1);

    back(w);
    left.close();
    await w.passes(TURN_KEPT_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect(kept.seen).toEqual(['open']);
    expect(left.seen).toEqual([]);
    w.r.fx.layer.close();
  });

  test('a relay that never answers, and no signal from the browser: the others wait ten seconds for it, not its 45', async () => {
    const w = await away();
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    const bus = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    // The loop's own read is what dials, and hangs.
    expect(w.dialled.filter(host => host === RELAY_HOST)).toHaveLength(1);

    back(w);
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect([chat.seen, bus.seen]).toEqual([['open'], ['open']]);
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    // The one that hung ends at its own deadline and changes nothing for the others.
    w.r.timers.fire(RELAY_SESSION_DEADLINE_MS);
    await settle();
    expect([chat.seen, bus.seen]).toEqual([['open'], ['open']]);
    w.r.fx.layer.close();
  });

  test('a silent relay, one quick “no daemon here” after it, and the machine is back: the next retry finds it, not the end of the first dial', async () => {
    const w = await away();
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    const bus = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    w.hosts[RELAY_HOST] = { kind: 'absent', code: 4404 };
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(chat.seen).toEqual(['closed 4404']);

    // The loop's own read still hangs on the silent socket, and will for another half minute.
    back(w);
    await w.passes(reconnectDelayMs(1, 0));
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect(bus.seen).toEqual(['open']);
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    w.r.fx.layer.close();
  });

  test('the same, and the browser says “online”: a session dials then, though the loop’s own read still hangs', async () => {
    const w = await away();
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    const bus = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    w.hosts[RELAY_HOST] = { kind: 'absent', code: 4404 };
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(chat.seen).toEqual(['closed 4404']);

    back(w);
    // No time has passed since that answer: "online" is news, and the answer from before it is not believed.
    w.r.router.dialAgain(w.r.fx.daemonId);
    w.health.retryNow(w.r.fx.daemonId);
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect(bus.seen).toEqual(['open']);
    w.r.fx.layer.close();
  });

  test('“online” within the moment a “no daemon here” is believed really dials', async () => {
    const w = await away();
    back(w);
    w.r.router.dialAgain(w.r.fx.daemonId);
    w.health.retryNow(w.r.fx.daemonId);
    await settle();
    expect(w.dialled).toContain(RELAY_HOST);
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    w.r.fx.layer.close();
  });

  test('the default with a tunnel: a race where both are silent holds the next walk ten seconds, not its 49', async () => {
    const w = await away({ preference: 'default', carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }] });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    const bus = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(raceHeadStartMs(undefined));
    expect(w.dialled.filter(host => host !== DIRECT_HOST)).toEqual([TUNNEL_HOST, RELAY_HOST]);

    // Only the tunnel comes back, and nothing in the browser says so.
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect([chat.seen, bus.seen]).toEqual([['open'], ['open']]);
    expect(w.dialled.filter(host => host === RELAY_HOST)).toHaveLength(1);
    w.r.fx.layer.close();
  });

  test('and the overtaken race is over: it neither times out the winner nor wins late', async () => {
    const late = Promise.withResolvers<void>();
    const w = await away({ preference: 'default', carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }] });
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: late.promise };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(raceHeadStartMs(undefined));
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(chat.seen).toEqual(['open']);
    const shown = () => {
      const choice = w.r.router.choice(w.r.fx.daemonId);
      return choice?.ok === true ? choice.method.kind : 'none';
    };

    const heard: string[] = [];
    w.health.subscribe(w.r.fx.daemonId, () => heard.push(w.health.state(w.r.fx.daemonId).kind));

    // The deadline of its tunnel leg, then its relay answers after all.
    await w.passes(DIRECT_ACCEPT_CAP_MS);
    expect(shown()).toBe('tunnel');
    late.resolve();
    await settle();
    w.r.timers.fire(RELAY_SESSION_DEADLINE_MS);
    await settle();

    expect(shown()).toBe('tunnel');
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    // The loop's own read, which led that race, went the winner's way; so does the next request.
    w.dialled.length = 0;
    expect(await w.ask()).toBe('200');
    expect(w.dialled).toEqual([]);
    expect(new Set(carriedOver(w.r.fx).map(line => line.split(' ')[1]))).toEqual(new Set(['tunnel']));
    // Its closed legs are no outage, no drop and no part of the live figures.
    expect(heard).toEqual([]);
    expect(w.booked).toEqual({ drops: [], figures: new Set(['tunnel']) });
    w.r.fx.layer.close();
  });

  test('the overtaken race and the one beside it get in at the same moment: one winner, and everybody is in', async () => {
    const late = Promise.withResolvers<void>();
    const w = await away({ preference: 'default', carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }] });
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: late.promise };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const streams = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => w.stream(path));
    const panel = w.ask();
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(raceHeadStartMs(undefined));
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(TURN_LASTS_MS);
    late.resolve();
    await w.passes(STREAM_LEADS_AFTER_MS);
    await w.passes(DIRECT_ACCEPT_CAP_MS);
    w.r.timers.fire(RELAY_SESSION_DEADLINE_MS);
    await settle();

    expect(streams.map(stream => stream.seen)).toEqual([['open'], ['open'], ['open']]);
    expect(await panel).toBe('200');
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    expect(w.r.router.choice(w.r.fx.daemonId)?.ok).toBe(true);
    expect(await w.ask()).toBe('200');
    expect(w.booked.drops).toEqual([]);
    w.r.fx.layer.close();
  });

  test('a session that has got in, and whose write is not answered yet, is never closed by a later one', async () => {
    const [first, second, answer] = [0, 1, 2].map(() => Promise.withResolvers<void>()) as [
      PromiseWithResolvers<void>,
      PromiseWithResolvers<void>,
      PromiseWithResolvers<void>,
    ];
    const w = await away({ read: false });
    let writes = 0;
    w.r.fx.route = async request => {
      if (request.method === 'POST') {
        writes += 1;
        await answer.promise;
      }
      return jsonResponse({});
    };
    w.pass(5_000);
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: first.promise };
    const pressed = w.ask('POST');
    await settle();
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: second.promise };
    const chat = w.stream('/v1/events');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(w.dialled.filter(host => host === RELAY_HOST)).toHaveLength(2);
    first.resolve();
    await settle();
    expect(writes).toBe(1);

    second.resolve();
    await settle();
    expect(chat.seen).toEqual(['open']);
    answer.resolve();

    expect(await pressed).toBe('200');
    expect(writes).toBe(1);
    expect(w.booked.drops).toEqual([]);
    w.r.fx.layer.close();
  });

  test('two sessions hang on silent races of their own: when a third gets in, all of them are in at that moment', async () => {
    const w = await away({ preference: 'default', carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }] });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const streams = ['/v1/events', '/v1/bus', '/v1/draft', '/v1/sync'].map(path => w.stream(path));
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(raceHeadStartMs(undefined));
    // The loop's read is passed, the first stream goes beside it, and hangs as well.
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    await w.passes(raceHeadStartMs(undefined));
    expect(w.dialled.filter(host => host !== DIRECT_HOST)).toEqual([TUNNEL_HOST, RELAY_HOST, TUNNEL_HOST, RELAY_HOST]);
    expect(streams.map(stream => stream.seen)).toEqual([[], [], [], []]);
    // Sockets that do not even open keep a place on the tunnel no longer than this.
    await w.passes(PLACE_HELD_MS);

    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);

    // No time has passed since the third got in.
    expect(streams.map(stream => stream.seen)).toEqual([['open'], ['open'], ['open'], ['open']]);
    expect(await w.ask()).toBe('200');
    w.r.fx.layer.close();
  });

  test('under Auto a stuck walk that follows another onto the relay does not hold the page there: the next session is on WebRTC', async () => {
    let machine = false;
    const w = await away({
      preference: 'auto',
      offers: async () => {
        if (!machine) throw new Error('the connection was lost');
        return new Response('{}');
      },
    });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    w.hosts[PEER_HOST] = { kind: 'carries', carrier: 'webrtc' };
    const chat = w.stream('/v1/events');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    back(w);
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(chat.seen).toEqual(['open']);
    expect(await w.ask()).toBe('200');

    machine = true;
    const bus = w.stream('/v1/bus');
    await settle();
    expect(bus.seen).toEqual(['open']);
    const choice = w.r.router.choice(w.r.fx.daemonId);
    expect(choice?.ok === true && choice.method.kind).toBe('webrtc');
    w.r.fx.layer.close();
  });

  test('sessions that joined a silent race before the outage was known go the way of the one that gets in later', async () => {
    const w = await away({
      preference: 'default',
      unknown: true,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
    });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const leads = w.stream('/v1/events');
    const joined = w.stream('/v1/bus');
    await settle();
    expect(w.dialled).toEqual([TUNNEL_HOST]);
    // The last session that was alive is lost, which is how the page learns of it.
    w.health.outage(w.r.fx.daemonId, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(FIRST_RETRY_MS);

    expect([leads.seen, joined.seen]).toEqual([['open'], ['open']]);
    w.r.fx.layer.close();
  });

  test('a session that waited for a race and followed its winner to a relay gone silent does not dial that relay again', async () => {
    const w = await away({
      preference: 'default',
      unknown: true,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
    });
    // One session gets in over the relay, which says nothing to the next.
    let dials = 0;
    w.answers(RELAY_HOST, () => {
      dials += 1;
      return dials === 1 ? { kind: 'carries', carrier: 'relay' } : { kind: 'silent' };
    });
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const streams = ['/v1/events', '/v1/bus'].map(path => w.stream(path));
    await settle();
    expect(w.dialled).toEqual([TUNNEL_HOST]);
    w.health.outage(w.r.fx.daemonId, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
    await w.passes(raceHeadStartMs(undefined));
    expect(streams.map(stream => stream.seen)).toEqual([['open'], []]);
    expect(dials).toBe(2);

    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(RELAY_SESSION_DEADLINE_MS);

    expect(streams.map(stream => stream.seen)).toEqual([['open'], ['open']]);
    expect(dials).toBe(2);
    w.r.fx.layer.close();
  });

  for (const first of ['says a first word and hangs', 'is silent, and so is the tunnel it goes to next'] as const)
    test(`an old race ${first}: who waited on it is in when another gets in, and its end changes nothing`, async () => {
      const w = await away({
        preference: 'default',
        unknown: true,
        carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
      });
      const answers: ScriptedHost = { kind: 'carries', carrier: 'tunnel' };
      const fails: ScriptedHost =
        first === 'says a first word and hangs'
          ? { kind: 'impostor', answer: () => new Promise(() => undefined) }
          : { kind: 'silent' };
      w.hosts[RELAY_HOST] = { kind: 'silent' };
      w.hosts[TUNNEL_HOST] = fails;
      const leads = w.stream('/v1/events');
      const joined = w.stream('/v1/bus');
      await settle();
      expect(w.dialled).toEqual([TUNNEL_HOST]);
      w.health.outage(w.r.fx.daemonId, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
      // The loop's read gets in; every tunnel dialled after it by the one that led the old race is bad again.
      let got = 0;
      w.answers(TUNNEL_HOST, () => {
        got += 1;
        return first === 'says a first word and hangs' || got !== 2 ? answers : fails;
      });
      await w.passes(FIRST_RETRY_MS);

      expect(joined.seen).toEqual(['open']);
      expect(leads.seen).toEqual([]);
      const said = w.r.router.choice(w.r.fx.daemonId);
      expect(said?.ok === true && said.method.kind).toBe('tunnel');
      expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });

      // The way it was sent to may be bad for it as well: then it goes on with what it had not tried.
      w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay' };
      await w.passes(DIRECT_ACCEPT_CAP_MS);
      expect(leads.seen).toEqual(['open']);
      if (first === 'says a first word and hangs') expect(w.r.router.choice(w.r.fx.daemonId)).toBe(said);
      expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
      w.r.fx.layer.close();
    });

  test('what an old race heard from a machine that is not ours never says so after the real one is back', async () => {
    const w = await away({
      preference: 'default',
      unknown: true,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
    });
    w.hosts[TUNNEL_HOST] = { kind: 'absent', code: 4404 };
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const old = w.stream('/v1/events');
    await settle();
    expect(w.dialled).toEqual([TUNNEL_HOST, RELAY_HOST]);
    w.health.outage(w.r.fx.daemonId, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
    // The loop's read gets in over the tunnel; whatever the old one dials after that finds nothing at all.
    let got = 0;
    w.answers(TUNNEL_HOST, () => {
      got += 1;
      return got === 1 ? { kind: 'carries', carrier: 'tunnel' } : { kind: 'dead' };
    });
    w.answers(RELAY_HOST, () => ({ kind: 'dead' }));
    await w.passes(FIRST_RETRY_MS);
    // A refusal beside a session that is open there is asked again a few times.
    for (let redial = 0; redial < REFUSED_REDIALS_MAX; redial += 1)
      await w.passes(Math.round((REFUSED_REDIAL_MS / 2) * 1.6));

    expect(got).toBeGreaterThan(1);
    expect(old.seen).toHaveLength(1);
    expect(old.seen).not.toEqual([`closed ${String(DAEMON_REPLACED_CLOSE_CODE)}`]);
    expect(w.health.state(w.r.fx.daemonId).kind).not.toBe('unknown');
    w.r.fx.layer.close();
  });

  for (const [says, preference, kind, code] of [
    ['another machine answer', 'auto', 'direct', DAEMON_REPLACED_CLOSE_CODE],
    ['that nobody holds the machine', 'relay', 'relay', RELAY_CLOSE_CODES.daemonAbsent],
  ] as const)
    test(`a walk that heard ${says} on its first ${kind} address says so no more once another session got in`, async () => {
      const w = await away({
        preference,
        unknown: true,
        read: false,
        carriers: [
          { kind, url: `${kind === 'direct' ? 'https' : 'wss'}://first.example` },
          { kind, url: `${kind === 'direct' ? 'https' : 'wss'}://second.example` },
        ],
      });
      w.hosts['first.example'] = { kind: 'absent', code: 4404 };
      w.hosts['second.example'] = { kind: 'silent' };
      const old = w.stream('/v1/events');
      await settle();
      expect(w.dialled.filter(host => host.endsWith('.example'))).toEqual(['first.example', 'second.example']);
      const second = w.sockets.at(-1);
      // Longer than a relay's "no daemon" is believed.
      w.pass(1_000);
      w.hosts['first.example'] = { kind: 'carries', carrier: kind };
      const other = w.stream('/v1/bus');
      await settle();
      expect(other.seen).toEqual(['open']);
      second?.close(1006, '');
      await settle();

      expect(old.seen).toHaveLength(1);
      expect(old.seen).not.toEqual([`closed ${String(code)}`]);
      const state = w.health.state(w.r.fx.daemonId);
      // A machine taken for another one is `unknown` to the connection model.
      expect(state.kind).not.toBe('unknown');
      expect(state.kind === 'reconnecting' ? state.cause : undefined).not.toBe('daemon-unreachable');
      w.r.fx.layer.close();
    });

  test('a session to another machine says nothing about this one', async () => {
    const w = await away({
      unknown: true,
      read: false,
      carriers: ['first', 'second'].map(host => ({ kind: 'relay', url: `wss://${host}.example` })),
    });
    w.hosts['first.example'] = { kind: 'absent', code: 4404 };
    w.hosts['second.example'] = { kind: 'silent' };
    const seen = w.stream('/v1/events').seen;
    await settle();
    const second = w.sockets.at(-1);
    // Another machine on the same page gets in.
    w.hosts['other.example'] = { kind: 'impostor', answer: () => new Promise<never>(() => undefined) };
    const carriers = [{ kind: 'relay', url: 'wss://other.example' }];
    const other = w.r.router.dial({ ...w.r.daemon, daemon: `fy_daemon_${'A'.repeat(43)}`, carriers })({
      onText: () => undefined,
      onBinary: () => undefined,
      onClose: () => undefined,
    });
    await settle();
    expect(w.dialled).toEqual(['first.example', 'second.example', 'other.example']);
    // The first frame opens it.
    other.send(new Uint8Array(1));
    await settle();
    other.accepted?.();
    second?.close(1006, '');
    await settle();

    expect(seen).toHaveLength(1);
    expect(w.health.state(w.r.fx.daemonId)).toMatchObject({ kind: 'reconnecting', cause: 'daemon-unreachable' });
    w.r.fx.layer.close();
  });

  test('who waits on a race that hangs goes as soon as another walk found the winner, absence or not', async () => {
    const w = await away({
      preference: 'default',
      unknown: true,
      read: false,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
    });
    // The tunnel says its first word, which wins a race, and hangs.
    w.hosts[TUNNEL_HOST] = { kind: 'impostor', answer: () => new Promise<never>(() => undefined) };
    let answers = (): void => undefined;
    w.hosts[RELAY_HOST] = {
      kind: 'carries',
      carrier: 'relay',
      when: new Promise<void>(resolve => (answers = resolve)),
    };
    const [first, second, third] = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => w.stream(path));
    await settle();
    expect(w.dialled).toEqual([TUNNEL_HOST]);
    w.sockets.at(-1)?.close(1006, '');
    await settle();
    // The first goes on to the relay; the second runs a race of its own, and the third waits on that.
    expect(w.dialled.toSorted()).toEqual([TUNNEL_HOST, TUNNEL_HOST, RELAY_HOST].toSorted());
    expect(w.health.state(w.r.fx.daemonId).kind).not.toBe('reconnecting');
    answers();
    await settle();

    expect([first?.seen, second?.seen, third?.seen]).toEqual([['open'], [], ['open']]);
    w.r.fx.layer.close();
  });

  test('a request lost with its session does not make the page reconnect while another of its sessions is alive', async () => {
    const w = await away({ unknown: true, read: false });
    back(w);
    w.r.fx.route = async request => {
      if (request.method === 'POST') await new Promise(() => undefined);
      return jsonResponse({});
    };
    expect(await w.ask()).toBe('200');
    const chat = w.stream('/v1/events');
    await settle();
    expect(chat.seen).toEqual(['open']);
    const pressed = w.ask('POST');
    await settle();
    w.sockets[0]?.close(1006, '');
    await settle();

    expect(await pressed).not.toBe('200');
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    expect(w.r.router.choice(w.r.fx.daemonId)?.ok).toBe(true);
    // Asked for a sign of life, it has the time it always has.
    await w.passes(LIVENESS_CHECK_DEADLINE_MS);
    expect(chat.seen).toEqual(['open']);
    // Alone it is what tells the page.
    w.sockets[1]?.close(1006, '');
    await settle();
    const alone = w.ask('POST');
    await settle();
    w.sockets[2]?.close(1006, '');
    expect(await alone).not.toBe('200');
    expect(w.health.state(w.r.fx.daemonId).kind).toBe('reconnecting');
    w.r.fx.layer.close();
  });

  test('a press that shares a hanging read goes through as soon as another session gets in', async () => {
    const w = await away();
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    w.pass(4_000);
    const pressed = w.ask('POST');
    await settle();

    back(w);
    await w.passes(TURN_LASTS_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);

    expect(chat.seen).toEqual(['open']);
    expect(await pressed).toBe('200');
    w.r.fx.layer.close();
  });

  test('a press under that default does not join the silent race either', async () => {
    const w = await away({
      preference: 'default',
      read: false,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
    });
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const chat = w.stream('/v1/events');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(w.dialled).toContain(TUNNEL_HOST);
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    w.pass(5_000);
    expect(await w.ask('POST')).toBe('200');
    expect(chat.seen).toEqual([]);
    w.r.fx.layer.close();
  });

  test('a silent relay that stays silent: the walk that hung ends at its deadline, and those behind it end like it', async () => {
    const w = await away();
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    await w.passes(FIRST_RETRY_MS);
    const panel = w.ask();
    await settle();
    w.r.timers.fire(RELAY_SESSION_DEADLINE_MS);
    await settle();
    expect(await panel).toContain('did not open a session in time');
    w.r.fx.layer.close();
  });

  test('a press fails as quickly as it did, with the same words, and finds the machine the moment it is back', async () => {
    const w = await away();
    await w.passes(FIRST_RETRY_MS);
    w.pass(5_000);
    w.dialled.length = 0;
    // No timer runs in between: it is not waiting for the loop's next attempt.
    expect(await w.ask('POST')).toBe(w.first);
    expect(w.dialled).toEqual([RELAY_HOST]);
    expect(await w.ask('GET')).toBe(w.first);
    expect(w.dialled).toEqual([RELAY_HOST]);

    back(w);
    w.pass(5_000);
    expect(await w.ask('POST')).toBe('200');
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    w.r.fx.layer.close();
  });
});

describe('a machine that is there, where one session is refused', () => {
  test('a relay with no place left refuses one stream; the next is not made to wait for it', async () => {
    const w = await away();
    back(w);
    await w.passes(FIRST_RETRY_MS);
    expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
    // One request finds no place and nothing else to try: the model says "reconnecting", though a session is alive.
    w.health.outage(w.r.fx.daemonId, { failures: [], daemonAbsent: false, relaysNeverOpened: false });
    const chat = w.stream('/v1/events');
    await settle();
    expect(chat.seen).toEqual(['open']);
    w.r.fx.layer.close();
  });

  test('with no session alive, the walk that met the full relay gives the ones behind it that answer', async () => {
    const w = await away({ read: false });
    w.hosts[RELAY_HOST] = { kind: 'absent', code: 4429, reason: 'session limit reached' };
    const chat = w.stream('/v1/events');
    const bus = w.stream('/v1/bus');
    await settle();
    await w.passes(FIRST_RETRY_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(chat.seen).toEqual(['closed 4429']);
    // Its turn is spent, not handed on: five more dials would only meet the same full relay.
    const dials = w.dialled.length;
    await w.passes(TURN_KEPT_MS);
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(bus.seen).toEqual([]);
    expect(await w.ask()).toContain('session limit reached (4429)');
    expect(w.dialled).toHaveLength(dials);

    back(w);
    await w.passes(reconnectDelayMs(1, 0));
    await w.passes(STREAM_LEADS_AFTER_MS);
    expect(bus.seen).toEqual(['open']);
    w.r.fx.layer.close();
  });
});

describe('what never waits, and what sets everybody free', () => {
  test('“Tunnel only”: the walk let through asks the machine for its tunnel over the control lane, which has no turn', async () => {
    const w = await away({ preference: 'tunnel', carriers: [RELAY] });
    w.r.fx.route = async request =>
      jsonResponse(
        request.path === '/v1/tunnel'
          ? { enabled: true, explicit: true, state: 'up', tunnelUrl: TUNNEL_URL, sentence: 'Tunnel: up' }
          : {},
      );
    back(w);
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    const chat = w.stream('/v1/events');
    // Past the time a lookup's answer is reused.
    w.pass(60_000);
    await w.passes(FIRST_RETRY_MS);

    expect(carriedOver(w.r.fx)).toContain('/v1/tunnel relay');
    expect(chat.seen).toEqual(['open']);
    w.r.fx.layer.close();
  });

  test('an unpair, a pairing made anew and a changed setting end every session that waits, and the next one dials', async () => {
    const w = await away();
    const id = w.r.fx.daemonId;
    const unpaired = w.stream('/v1/events');
    await settle();
    w.r.router.clearDaemon(id);
    w.health.clearDaemon(id);
    await settle();
    expect(unpaired.seen).toHaveLength(1);
    const again: PairedDaemon = { ...w.r.daemon, pairedAt: 2 };
    back(w);
    w.pass(1_000);
    const paired = await w.r.connect(again);
    expect((await paired?.request({ method: 'GET', path: '/v1/projects' }))?.status).toBe(200);

    const v = await away();
    const waited = v.stream('/v1/events');
    await settle();
    back(v);
    v.pass(1_000);
    v.r.router.rewalk(v.r.fx.daemonId);
    await settle();
    expect(waited.seen).toHaveLength(1);
    expect(v.health.state(v.r.fx.daemonId)).toEqual({ kind: 'connected' });
    w.r.fx.layer.close();
    v.r.fx.layer.close();
  });
});

/** The WebRTC leg's own deadline: gathering, connecting, and the session over it. */
const OFFER_LASTS_MS = 15_000;

describe('a relay that opens and says nothing, before the page knows that the machine is away', () => {
  /** A page whose sessions all ended without a request under them: nothing has told it that the machine is away. */
  const lost = async (preference: 'default' | 'auto' | 'relay' | 'webrtc', had = true) => {
    const offers = { hang: false };
    const w = await away({
      preference,
      carriers: [RELAY, { kind: 'tunnel', url: TUNNEL_URL }],
      unknown: true,
      read: false,
      ...(preference === 'auto' || preference === 'webrtc'
        ? { offers: async () => (offers.hang ? await new Promise<Response>(() => undefined) : new Response('{}')) }
        : {}),
    });
    w.hosts[TUNNEL_HOST] = { kind: 'dead' };
    w.hosts[PEER_HOST] = { kind: 'carries', carrier: 'webrtc' };
    if (had) {
      back(w);
      expect(await w.ask()).toBe('200');
    }
    offers.hang = true;
    w.hosts[PEER_HOST] = { kind: 'dead' };
    w.hosts[RELAY_HOST] = { kind: 'silent' };
    for (const socket of w.sockets) socket.close(1006, '');
    await settle();
    w.dialled.length = 0;
    const heard: string[] = [];
    w.health.subscribe(w.r.fx.daemonId, () => heard.push(w.health.state(w.r.fx.daemonId).kind));
    const dials = (host: string) => w.dialled.filter(each => each === host).length;
    return { ...w, heard, dials, offers };
  };

  for (const preference of ['default', 'auto'] as const)
    test(`${preference}: the tunnel is looked at beside it, and found within three seconds of the return`, async () => {
      const w = await lost(preference);
      const streams = ['/v1/events', '/v1/bus'].map(path => w.stream(path));
      await settle();
      if (preference === 'auto') await w.passes(OFFER_LASTS_MS);
      const asked = w.dials(RELAY_HOST);
      expect(asked).toBeGreaterThan(0);
      const first = preference === 'auto' ? TUNNEL_TRY_EVERY_MS : ATTEMPT_LASTS_MS;
      const before = w.dials(TUNNEL_HOST);
      await w.passes(first);
      expect(w.dials(TUNNEL_HOST) - before).toBe(1);
      expect(streams.map(each => each.seen)).toEqual([[], []]);

      w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
      await w.passes(TUNNEL_TRY_EVERY_MS);

      expect(streams.map(each => each.seen)).toEqual([['open'], ['open']]);
      expect(w.dials(RELAY_HOST)).toBe(asked);
      expect(w.heard).not.toContain('reconnecting');
      // The next session goes there too.
      w.dialled.length = 0;
      expect(await w.ask()).toBe('200');
      expect(w.dials(RELAY_HOST)).toBe(0);
      w.r.fx.layer.close();
    });

  for (const [preference, silent, lasts] of [
    ['relay', 'the relay', RELAY_SESSION_DEADLINE_MS],
    ['webrtc', 'the offer', OFFER_LASTS_MS],
    ['webrtc', 'the channel', OFFER_LASTS_MS],
  ] as const)
    test(`“${preference} only”: a tunnel that is there is never dialled, while ${silent} is silent and after it`, async () => {
      const w = await lost(preference);
      w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
      if (silent === 'the channel') {
        w.offers.hang = false;
        w.hosts[PEER_HOST] = { kind: 'silent' };
      }
      const from = w.sockets.length;
      const chat = w.stream('/v1/events');
      await settle();
      const waits = (): number => (silent === 'the offer' ? w.r.timers.pending.filter(timer => timer.ms === lasts).length : w.held(from));
      expect(waits()).toBeGreaterThan(0);
      // Long enough for the first look and all that would follow it.
      await w.passes(ATTEMPT_LASTS_MS);
      for (let looks = 0; looks < 12; looks += 1) await w.passes(TUNNEL_TRY_EVERY_MS);
      expect(chat.seen).toEqual([]);
      expect(waits()).toBeGreaterThan(0);
      expect(w.dials(TUNNEL_HOST)).toBe(0);

      // Its whole wait is over, and the page knows that the machine is away.
      await w.passes(lasts);
      expect(chat.seen).toHaveLength(1);
      expect(chat.seen).not.toContain('open');
      expect(w.heard).toContain('reconnecting');
      const again = w.stream('/v1/events');
      await settle();
      for (let looks = 0; looks < 3; looks += 1) await w.passes(TUNNEL_TRY_EVERY_MS);
      expect(again.seen).not.toContain('open');
      expect(w.dials(TUNNEL_HOST)).toBe(0);
      w.r.fx.layer.close();
    });

  test('a slow link whose relay speaks after twelve seconds keeps its sessions, costs no other dial and is never called away', async () => {
    const w = await lost('default');
    const late = Promise.withResolvers<void>();
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: late.promise };
    const streams = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => w.stream(path));
    await settle();
    const asked = w.dials(RELAY_HOST);
    await w.passes(ATTEMPT_LASTS_MS);
    late.resolve();
    await settle();

    expect(streams.map(each => each.seen)).toEqual([['open'], ['open'], ['open']]);
    expect(w.dials(RELAY_HOST)).toBe(asked);
    expect(w.heard).not.toContain('reconnecting');
    // Nobody looks any more.
    const looked = w.dials(TUNNEL_HOST);
    await w.passes(TUNNEL_TRY_EVERY_MS);
    expect(w.dials(TUNNEL_HOST)).toBe(looked);
    w.r.fx.layer.close();
  });

  test('a look that is out when the relay refuses ends with it: nothing takes over the session that goes on', async () => {
    const w = await lost('default');
    const late = Promise.withResolvers<void>();
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    const from = w.sockets.length;
    const chat = w.stream('/v1/events');
    await settle();
    expect(w.dialled).toEqual([RELAY_HOST]);
    await w.passes(ATTEMPT_LASTS_MS);
    expect(w.dialled).toEqual([RELAY_HOST, TUNNEL_HOST]);

    // The relay is full, and dialled again: this time it is only slow.
    w.hosts[RELAY_HOST] = { kind: 'carries', carrier: 'relay', when: late.promise };
    w.sockets[from]?.close(RELAY_CLOSE_CODES.rendezvousBusy, 'full');
    await settle();
    expect(w.dialled).toEqual([RELAY_HOST, TUNNEL_HOST, RELAY_HOST]);
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.passes(TUNNEL_TRY_EVERY_MS);
    late.resolve();
    await settle();

    expect(chat.seen).toEqual(['open']);
    expect(w.dialled).toEqual([RELAY_HOST, TUNNEL_HOST, RELAY_HOST]);
    expect(w.held(from)).toBe(1);
    w.r.fx.layer.close();
  });

  test('a look that gets in after another session did over the relay moves nobody: the machine was there', async () => {
    const w = await lost('default');
    const [relay, tunnel] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let dial = 0;
    w.answers(RELAY_HOST, () => {
      dial += 1;
      return dial === 2 ? { kind: 'carries', carrier: 'relay', when: relay.promise } : { kind: 'silent' };
    });
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel', when: tunnel.promise };
    const streams = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => w.stream(path));
    await settle();
    expect(w.dials(RELAY_HOST)).toBe(3);
    await w.passes(ATTEMPT_LASTS_MS);
    expect(w.dials(TUNNEL_HOST)).toBe(1);
    relay.resolve();
    await settle();
    tunnel.resolve();
    await settle();

    expect(streams.map(each => each.seen)).toEqual([['open'], ['open'], []]);
    expect(w.dials(RELAY_HOST)).toBe(3);
    w.r.fx.layer.close();
  });

  test('a page that never had a session waits as before', async () => {
    const w = await lost('default', false);
    w.stream('/v1/events');
    await settle();
    const before = w.dials(TUNNEL_HOST);
    await w.passes(ATTEMPT_LASTS_MS);
    await w.passes(TUNNEL_TRY_EVERY_MS);
    expect(w.dials(TUNNEL_HOST)).toBe(before);
    w.r.fx.layer.close();
  });

  test('a look that opened and heard nothing is the last: the machine counts those', async () => {
    const w = await lost('default');
    w.stream('/v1/events');
    w.stream('/v1/bus');
    await settle();
    w.hosts[TUNNEL_HOST] = { kind: 'opens' };
    const before = w.dials(TUNNEL_HOST);
    await w.passes(ATTEMPT_LASTS_MS);
    for (let i = 0; i < 3; i += 1) await w.passes(TUNNEL_TRY_EVERY_MS);
    expect(w.dials(TUNNEL_HOST) - before).toBe(1);
    w.r.fx.layer.close();
  });
});
