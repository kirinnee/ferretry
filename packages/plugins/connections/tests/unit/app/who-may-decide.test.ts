/**
 * WHO MAY DECIDE AFTER AN ABSENCE (`CarrierRouter.#era`), over random lives of a page.
 *
 * Every socket has a fate of its own: refused, silent, busy, late, or it says its first word and then hangs or is slow.
 * The machine goes and comes back several times, sessions drop, a person presses, the network returns, the carriers are
 * walked anew, the pairing is cleared. Through the real shell transport, router, connection model and kernel sessions, on
 * one ordered clock. No relay here counts places or dials, so "everybody is in" is not limited by them.
 */
import { describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { PLACE_WAIT_MAX_MS, REDIALS_END_MS } from '../../../app/carriers/proving-places.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { DaemonConnectionHealth } from '../../../app/lib/connection-health.ts';
import { FRAME_KINDS, HEARTBEAT_REQUEST, HEARTBEAT_RESPONSE } from '../../../worker/src/lib/index.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { rig } from '../../support/router-rig.ts';

const LIVES = 8;
const RELAY = { kind: 'relay', url: 'wss://relay.example' };
const TUNNEL = { kind: 'tunnel', url: 'https://k3x9.tunnels.example.com' };
type Kind = 'relay' | 'tunnel';
const KINDS: Record<string, Kind> = { 'relay.example': 'relay', 'k3x9.tunnels.example.com': 'tunnel' };
type Fate = 'answers' | 'refused' | 'stranger' | 'busy' | 'silent' | 'late' | 'hangs' | 'slow';

/** Once one carrier answers, the longest until every walk that is not on a bad socket of its own is in. */
const ALL_IN_MS = 50_000;
/** And the ones that are: the relay's own deadline later. */
const LAST_IN_MS = 100_000;

interface Socket {
  readonly kind: Kind;
  readonly at: number;
  readonly fate: Fate;
  heard: boolean;
  /** The daemon's first sealed record arrived, and then: the page took the session. */
  sealed: boolean;
  /** The how manyeth session of the page it is; 0 until then. */
  in: number;
  /** Nothing is held back: what the daemon says arrives. */
  flows: boolean;
  over: boolean;
  /** When it was over. */
  until: number;
  drop: () => void;
}

const numbers = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** The end of a story that went wrong. */
const told = (story: readonly string[], wrong: string): Error =>
  new Error(['', ...story.slice(0, 1), ...story.slice(-45), wrong].join('\n'));

async function live(seed: number): Promise<void> {
  const random = numbers(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)] as T;
  const chosen = pick<CarrierPreference | undefined>([undefined, undefined, 'auto', 'auto', 'tunnel', 'relay']);
  const carriers = chosen === 'tunnel' ? [RELAY, TUNNEL] : pick([[RELAY, TUNNEL], [RELAY, TUNNEL], [RELAY]]);
  const story: string[] = [`life ${String(seed)}: ${chosen ?? 'default'}, ${String(carriers.length)} carriers`];
  let now = 0;
  let stirred = 0;
  const sockets: Socket[] = [];
  /** A session that answers every sign of life in time, and was closed for want of one. */
  let cut: Socket | undefined;
  let due: { readonly at: number; readonly run: () => void }[] = [];
  const after = (ms: number, run: () => void): void => {
    stirred += 1;
    due.push({ at: now + ms, run });
  };
  /** A handshake is under way: it takes no time on this clock. */
  const busy = (): boolean =>
    sockets.some(socket => socket.heard && socket.in === 0 && !socket.over && (socket.sealed || socket.flows));
  const settle = async (): Promise<void> => {
    for (let quiet = 0, seen = stirred, waited = 0; quiet < 6 || (busy() && waited < 500); quiet += 1, waited += 1) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (stirred !== seen) quiet = 0;
      seen = stirred;
    }
  };
  /** What a socket dialled now meets. */
  let fates: Record<Kind, readonly Fate[]> = { relay: ['answers'], tunnel: ['answers'] };
  const hosts: Record<string, ScriptedHost> = { 'laptop.example.test': { kind: 'dead' } };
  const page: { read?: () => Promise<unknown>; health?: DaemonConnectionHealth } = {};

  const r = await rig(
    hosts,
    carriers,
    chosen ?? 'relay',
    null,
    network => url => {
      const host = new URL(url).host;
      const kind = KINDS[host];
      stirred += 1;
      if (kind === undefined) {
        // The address the page was paired over, which is never there: heard since the newest session got in, it counts too.
        const paired = network.openSocket(url);
        const dead: BrowserSocket = {
          binaryType: 'arraybuffer',
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
          send: data => paired.send(data),
          close: (code, reason) => {
            may.reconnect = true;
            paired.close(code, reason);
          },
        };
        paired.onclose = event => {
          stirred += 1;
          may.reconnect = true;
          dead.onclose?.(event);
        };
        return dead;
      }
      const fate = pick(fates[kind]);
      const wait = 1_000 + Math.floor(random() * 60_000);
      const later = (): Promise<void> => new Promise(resolve => after(wait, resolve));
      hosts[host] =
        fate === 'refused'
          ? kind === 'relay'
            ? { kind: 'absent', code: 4404 }
            : { kind: 'dead' }
          : fate === 'stranger'
            ? { kind: 'absent', code: 4404 }
            : fate === 'busy'
              ? { kind: 'absent', code: 4429, reason: 'full' }
              : fate === 'silent'
                ? { kind: 'silent' }
                : fate === 'hangs'
                  ? { kind: 'impostor', answer: () => new Promise(() => undefined) }
                  : { kind: 'carries', carrier: kind, ...(fate === 'late' ? { when: later() } : {}) };
      const inner = network.openSocket(url);
      const socket: Socket = {
        kind,
        at: now,
        fate,
        heard: false,
        sealed: false,
        in: 0,
        flows: fate === 'answers' || fate === 'late',
        over: false,
        until: 0,
        drop: () => inner.close(1006, ''),
      };
      sockets.push(socket);
      story.push(`${String(now)} dial ${kind}, ${fate}`);
      let pongAt = 0;
      let unanswered = false;
      const outer: BrowserSocket = {
        binaryType: 'arraybuffer',
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: data => {
          stirred += 1;
          if (data !== HEARTBEAT_REQUEST) inner.send(data);
          else if (socket.in === 0) unanswered = true;
          else {
            // Now and then a sign of life is late, but never too late for its link.
            pongAt = Math.max(pongAt, random() < 0.1 ? now + 1_000 + Math.floor(random() * 3_800) : now);
            const pong = (): void =>
              socket.over ? undefined : outer.onmessage?.({ data: HEARTBEAT_RESPONSE } as never);
            if (pongAt === now) queueMicrotask(pong);
            else after(pongAt - now, pong);
          }
        },
        close: (code, reason) => {
          if (!socket.over) story.push(`${String(now)} ${kind} of ${String(socket.at)} closed here: ${reason ?? ''}`);
          if (!socket.over && socket.in === 0 && reason !== 'another carrier answered first') failed(socket);
          if (socket.in > 0 && !socket.over && !unanswered && reason === 'no heartbeat') cut = socket;
          ended(socket);
          socket.over = true;
          inner.close(code, reason);
        },
      };
      const deliver = (event: { data: unknown }): void => {
        stirred += 1;
        if (socket.over) return;
        socket.heard = true;
        if (event.data instanceof ArrayBuffer && new Uint8Array(event.data)[2] === FRAME_KINDS.data)
          socket.sealed = true;
        outer.onmessage?.(event as never);
      };
      let held: { data: unknown }[] | undefined = fate === 'slow' ? [] : undefined;
      if (held !== undefined)
        after(wait, () => {
          const events = held ?? [];
          held = undefined;
          socket.flows = true;
          for (const event of events) deliver(event);
        });
      inner.onopen = () => outer.onopen?.();
      inner.onmessage = event => {
        if (held !== undefined && socket.heard) held.push(event);
        else deliver(event);
      };
      inner.onclose = event => {
        stirred += 1;
        if (!socket.over && socket.in === 0) failed(socket);
        ended(socket);
        socket.over = true;
        outer.onclose?.(event);
      };
      return outer;
    },
    () => {
      const health = new DaemonConnectionHealth(
        {
          now: () => now,
          random,
          isOnline: () => true,
          schedule: (run, ms) => {
            let runs = true;
            after(ms, () => {
              if (runs) run();
            });
            return () => {
              runs = false;
            };
          },
        },
        async () => await page.read?.(),
      );
      page.health = health;
      return {
        after,
        now: () => now,
        random,
        chosen: () => chosen !== undefined,
        health,
        outages: health,
        drops: { dropped: () => undefined, reconnected: taken },
      };
    },
  );
  r.fx.acceptStreams();
  const { health } = page;
  const transport = await r.connect();
  if (transport === undefined || health === undefined) throw new Error('no transport');
  const id = r.fx.daemonId;

  // ---- what the page may say, told from the sockets alone
  const alive = (): Socket[] => sockets.filter(socket => socket.in > 0 && !socket.over);
  /** The connection model says the machine is away: over at once when a session that was alive all the time answers. */
  let absent = false;
  health.subscribe(id, () => {
    if (health.state(id).kind === 'reconnecting') absent = true;
    else
      queueMicrotask(() => {
        absent = health.state(id).kind === 'reconnecting';
      });
  });
  /** An absence has ended on this page and none is running: its rule holds from there on (a page with none has no such rule). */
  let ruled = false;
  /** How many sockets there were when it ended: the ones from there on are dialled in the era that runs. */
  let since = 0;
  /**
   * What the page may say by the evidence of the running era alone, until the next session gets in: a dial of it failed on
   * the carrier the page names, or on any; somebody else answered at the tunnel; the relay said it holds no daemon.
   */
  const may = { drop: false, reconnect: false, replaced: false, absent: false };
  /** Its last session closed and no request was lost: the page names that carrier until the next session is in. */
  let emptied: Kind | undefined;
  /**
   * Until when a dial may still wait for a place on the tunnel, or for its redial there, and then give up: that is a dial that
   * failed, though no socket of it is seen here.
   */
  let waits = 0;
  let justOver = false;
  let named: Kind | undefined;
  let accepted = 0;
  /** Two handshakes ended in one moment: which session got in first is not told by the sockets. */
  let tied = false;
  let asking = 0;
  let streams: { open: boolean; asked: boolean }[] = [];
  function entered(socket: Socket): void {
    story.push(`${String(now)} ${socket.kind} of ${String(socket.at)} is in`);
    if (absent) {
      tied = false;
      since = sockets.length;
      justOver = true;
      ruled = true;
    }
    absent = false;
    Object.assign(may, { drop: false, reconnect: false, replaced: false, absent: false });
    named = undefined;
    emptied = undefined;
    accepted += 1;
    socket.in = accepted;
  }
  function taken(): void {
    stirred += 1;
    const [socket, other] = sockets.filter(one => one.sealed && one.in === 0 && !one.over);
    if (socket !== undefined) entered(socket);
    if (other !== undefined) tied = true;
  }
  function ended(socket: Socket): void {
    if (socket.over) return;
    socket.until = now;
    if (socket.in > 0 && !alive().some(other => other !== socket && other.kind === socket.kind)) emptied = socket.kind;
    // A request was lost with it: the page may forget the carrier it was on, unless a later session proves that carrier.
    if (
      socket.in > 0 &&
      asking > 0 &&
      (tied || !alive().some(other => other.kind === socket.kind && other.in > socket.in))
    )
      may.drop = true;
  }
  function failed(socket: Socket): void {
    if (socket.kind === 'tunnel' && sockets.some(other => other !== socket && other.kind === 'tunnel' && !other.over))
      waits = Math.max(waits, now + REDIALS_END_MS);
    if (sockets.indexOf(socket) < since) return;
    if (socket.kind === named || named === undefined) may.drop = true;
    may.reconnect = true;
    if (socket.fate === 'stranger') may.replaced = true;
    if (socket.fate === 'refused' && socket.kind === 'relay') may.absent = true;
  }
  /** Walks with a socket of their own that is not in: they keep its deadline. A full link's, or a busy tunnel's, dials it again. */
  const stuck = (): number =>
    sockets.filter(
      socket =>
        socket.in === 0 &&
        (!socket.over || (socket.until > now - 4_000 && (socket.fate === 'busy' || socket.fate === 'refused'))),
    ).length;
  /** Two sessions are proving themselves on the tunnel: a third waits for a place there (`proving-places.ts`). */
  const noPlace = (): boolean =>
    sockets.filter(socket => socket.kind === 'tunnel' && socket.in === 0 && !socket.over).length >= 2;
  const outside = (): number => streams.filter(stream => stream.asked && !stream.open).length + (asking > 0 ? 1 : 0);
  const check = (): void => {
    if (noPlace()) waits = Math.max(waits, now + PLACE_WAIT_MAX_MS);
    if (cut !== undefined) throw told(story, `${String(now)}: the healthy ${cut.kind} of ${String(cut.at)} was cut`);
    const living = new Set(alive().map(socket => socket.kind));
    const unheard = sockets.slice(0, since).filter(socket => !socket.heard && !socket.over);
    if (unheard.length > 0)
      throw told(
        story,
        `${String(now)}: ${String(unheard.length)} silent sockets of the absence before are still open`,
      );
    if (living.size === 0 || !ruled) {
      named = undefined;
      return;
    }
    const waited = now <= waits;
    const choice = r.router.choice(id);
    const says = choice?.ok === true ? (choice.method.kind as Kind) : undefined;
    const state = health.state(id);
    // Forgotten by a dial that failed while it waited: nobody is named until the next session gets in.
    if (waited && says === undefined) may.drop = true;
    const wrong =
      says !== undefined && !living.has(says) && says !== emptied && !may.drop && !waited
        ? 'names a carrier nobody is on'
        : says === undefined && !may.drop && !waited
          ? 'names no carrier'
          : named !== undefined && living.has(named) && says !== named && !may.drop && !waited
            ? `left ${named}, which is alive`
            : state.kind === 'reconnecting' && !may.reconnect && !waited
              ? 'is reconnecting'
              : state.kind === 'reconnecting' && state.cause === 'daemon-unreachable' && !may.absent
                ? 'says the machine is away'
                : state.kind === 'unknown' && !may.replaced
                  ? 'takes the machine for another one'
                  : undefined;
    if (wrong !== undefined)
      throw told(
        story,
        `${String(now)} the page ${wrong}: ${says ?? 'none'}, ${state.kind}; alive ${[...living].join(' ')}`,
      );
    named = says;
  };

  // ---- the page
  page.read = async () => (await transport.request({ method: 'GET', path: '/v1/carriers' })).status === 200;
  let closing = false;
  streams = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => {
    const stream = { open: false, asked: false };
    const begin = (): void => {
      if (closing) return;
      stream.asked = true;
      transport.socket(path, {
        onOpen: () => {
          stirred += 1;
          stream.open = true;
        },
        onFrame: () => undefined,
        onClose: () => {
          stirred += 1;
          stream.open = false;
          stream.asked = false;
          after(1_000, begin);
        },
      });
    };
    begin();
    return stream;
  });
  let written = 0;
  const ask = (method: 'GET' | 'POST'): void => {
    asking += 1;
    written += 1;
    const path = method === 'GET' ? '/v1/projects' : `/v1/written/${String(written)}`;
    const done = (): void => {
      asking -= 1;
    };
    void transport.request({ method, path }).then(done, done);
  };
  const until = async (at: number): Promise<void> => {
    for (;;) {
      const next = due.filter(timer => timer.at <= at).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      due = due.filter(timer => timer !== next);
      now = Math.max(now, next.at);
      const before = stirred;
      next.run();
      await Promise.resolve();
      if (stirred !== before) await settle();
      else await new Promise<void>(resolve => setTimeout(resolve, 0));
      check();
      if (!justOver) continue;
      justOver = false;
      // Nobody waits for a walk of the absence: at this moment who is not in has a socket of its own.
      for (let waited = 0; outside() > stuck() && waited < 500; waited += 1)
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (outside() > stuck() && !noPlace())
        throw told(story, `${String(now)}: it is over, and ${String(outside() - stuck())} are still waiting`);
    }
    now = at;
  };
  const goes = (): void => {
    fates = {
      relay: pick<readonly Fate[]>([['refused'], ['silent'], ['refused', 'silent', 'busy', 'hangs', 'late', 'slow']]),
      tunnel: pick<readonly Fate[]>([
        ['refused'],
        ['silent'],
        ['stranger'],
        ['stranger', 'silent', 'hangs', 'late'],
        ['refused', 'silent', 'busy', 'hangs', 'late', 'slow'],
      ]),
    };
    story.push(`${String(now)} the machine goes: relay ${fates.relay.join()}, tunnel ${fates.tunnel.join()}`);
    for (const socket of alive()) if (random() < 0.9) socket.drop();
    ask('GET');
  };
  const back = (): void => {
    const good =
      carriers.length === 1 || chosen === 'relay'
        ? 'relay'
        : chosen === 'tunnel'
          ? 'tunnel'
          : pick<Kind>(['relay', 'tunnel']);
    const other = pick<readonly Fate[]>([['answers'], ['refused'], ['silent'], ['hangs', 'busy', 'silent']]);
    fates = good === 'relay' ? { relay: ['answers'], tunnel: other } : { tunnel: ['answers'], relay: other };
    story.push(`${String(now)} it is back: relay ${fates.relay.join()}, tunnel ${fates.tunnel.join()}`);
  };

  await settle();
  await until(2_000);
  const acts: (() => void)[] = [
    () => ask('GET'),
    () => ask('POST'),
    () => ask('POST'),
    () => health.retryNow(id),
    () => r.router.rewalk(id),
    () => {
      const one = pick(alive());
      if (one === undefined) return;
      story.push(`${String(now)} the ${one.kind} of ${String(one.at)} drops`);
      one.drop();
    },
    () => {
      if (random() < 0.7) return;
      story.push(`${String(now)} the pairing is cleared, and made again`);
      r.router.clearDaemon(id);
      health.clearDaemon(id);
      absent = false;
      ruled = false;
    },
  ];
  for (let absence = 0; absence < 2; absence += 1) {
    goes();
    await settle();
    for (let step = 0; step < 4; step += 1) {
      await until(now + Math.floor(random() ** 2 * 25_000));
      const act = pick(acts);
      story.push(`${String(now)} act ${String(acts.indexOf(act))}`);
      act();
      await settle();
      check();
    }
    back();
    await until(now + (absence === 0 ? Math.floor(random() * 20_000) : 0));
  }

  // ---- the machine is there: everybody is in
  const returned = now;
  const noticed = health.state(id).kind === 'reconnecting';
  await until(returned + ALL_IN_MS);
  // A page that did not notice (its last session ended with nothing asked of it) waits for the race that runs, as it always did.
  if (ruled && noticed && outside() > stuck() && !noPlace())
    throw told(story, `${String(now)}: ${String(outside())} are out, ${String(stuck())} are stuck`);
  await until(returned + LAST_IN_MS);
  if (outside() > 0 || streams.some(stream => !stream.open))
    throw told(story, `${String(now)}: ${String(outside())} never got in`);
  const writes = r.fx.requests.filter(request => request.path.startsWith('/v1/written/')).map(request => request.path);
  expect(new Set(writes).size).toBe(writes.length);
  closing = true;
  r.fx.layer.close();
}

describe('after an absence', () => {
  for (let first = 0; first < LIVES; first += 2)
    test(`random lives ${String(first)} and ${String(first + 1)}: the page names a carrier that is alive, no old walk changes it, and everybody gets in`, async () => {
      for (let seed = first; seed < first + 2; seed += 1) await live(seed);
    });
});
