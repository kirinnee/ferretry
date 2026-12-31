/**
 * A USERSPACE TCP SHAPER: a loopback listener that pipes each connection to one upstream through the pure link model in
 * `link.ts`. It shapes at the TCP byte level, so an HTTP request and a WebSocket are shaped alike, and it needs no
 * `tc`, no root and no network namespace.
 *
 *   - every connection is its own pair of queues (client → upstream, upstream → client), each a `LinkState`;
 *   - the three-way handshake is modelled by holding the client's FIRST bytes until one RTT after the accept;
 *   - `blackout()` stops forwarding in both directions (what is in flight is lost) and `endBlackout()` resets EVERY
 *     open connection, as a carrier reset does, then lets new connections through;
 *   - the byte counters say what each side OFFERED the link (`up`, `down`: counted on arrival, before the link holds it) and what
 *     was actually WRITTEN to the far side (`upWritten`, `downWritten`: what a blackout or a reset never lets through is not in
 *     them), per direction, per upstream.
 *
 * Loopback only (`127.0.0.1`, an ephemeral port), no outbound connection except to the one upstream it was given.
 */
import type { Socket, TCPSocketListener } from 'bun';
import { IDLE_LINK, type LinkProfile, type LinkState, schedule } from './link.ts';

/** What crossed one shaper since it started or was last reset. `up` is client → upstream, `down` is upstream → client. */
export interface ByteCounters {
  readonly up: number;
  readonly down: number;
  /** Bytes written to the upstream / to the client: what actually crossed the link. A reset or blackout leaves the rest out. */
  readonly upWritten: number;
  readonly downWritten: number;
  /** Connections accepted. */
  readonly connections: number;
}

/** The clock a shaper reads and sleeps on. A test injects one it can fire by hand; the default is the real one. */
export interface ShaperClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_CLOCK: ShaperClock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ShaperOptions {
  /** A name for logs and results (`site`, `daemon`). */
  readonly label: string;
  readonly upstream: { readonly hostname: string; readonly port: number };
  /** The loopback port to listen on; omitted, an ephemeral one. A walk that replaces a machine at the same address names the old port. */
  readonly port?: number;
  readonly profile: LinkProfile;
  /** In [0, 1); a seeded one makes a run repeatable. Default `Math.random`. */
  readonly random?: () => number;
  /** Default: the real clock. */
  readonly clock?: ShaperClock;
}

export interface Shaper {
  readonly label: string;
  /** The loopback port a client dials instead of the upstream's. */
  readonly port: number;
  /** New segments use this profile at once; segments already queued keep their schedule. */
  setProfile(profile: LinkProfile): void;
  profile(): LinkProfile;
  /**
   * Stops forwarding: both ways, or only `down` (upstream → client, so a request still arrives and its answer is lost).
   * Nothing in flight in a stopped direction is delivered.
   */
  blackout(direction?: 'both' | 'down'): void;
  /** Resets every open connection (a carrier reset) and forwards again. */
  endBlackout(): void;
  /**
   * Forwards again, but only on NEW connections: every one open now stays open and silent for ever, as a phone finds its sockets
   * after the network forgot them while it slept. Nobody is told; only asking and getting no answer shows it.
   */
  strand(): void;
  counters(): ByteCounters;
  resetCounters(): void;
  /** Connections currently open on the client side. */
  openConnections(): number;
  stop(): void;
}

/** A small seeded generator (mulberry32), so a run's loss pattern can be repeated. */
export const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** A socket write that survives a partial write: the rest goes out on `drain`. */
class Sink {
  private queue: Uint8Array[] = [];
  constructor(
    private readonly socket: Socket<unknown>,
    /** Told how many bytes the socket actually took, each time it takes some. */
    private readonly onWritten: (bytes: number) => void,
  ) {}
  write(bytes: Uint8Array): void {
    if (this.queue.length > 0) {
      this.queue.push(bytes);
      return;
    }
    const written = Math.max(this.socket.write(bytes), 0);
    this.onWritten(written);
    if (written < bytes.length) this.queue.push(bytes.subarray(written));
  }
  drain(): void {
    while (this.queue.length > 0) {
      const next = this.queue[0] as Uint8Array;
      const written = Math.max(this.socket.write(next), 0);
      this.onWritten(written);
      if (written < next.length) {
        this.queue[0] = next.subarray(written);
        return;
      }
      this.queue.shift();
    }
  }
}

type Direction = 'up' | 'down';

/** One accepted connection and its upstream. */
class Pipe {
  private link: Record<Direction, LinkState> = { up: IDLE_LINK, down: IDLE_LINK };
  private lastRelease: Record<Direction, number> = { up: 0, down: 0 };
  /** Segments the link holds, per direction, in the order they were offered (a TCP stream never reorders). */
  private readonly inFlight: Record<Direction, { releaseAt: number; bytes: Uint8Array }[]> = { up: [], down: [] };
  private readonly timers = new Set<unknown>();
  /** The one timer waiting on each direction's queue head. */
  private readonly wakeups: Record<Direction, unknown> = { up: undefined, down: undefined };
  private readonly openedAt: number;
  private upstream: Socket<unknown> | undefined;
  private upstreamSink: Sink | undefined;
  private clientSink: Sink | undefined;
  private readonly waiting: Uint8Array[] = [];
  private dead = false;
  /** Open, and silent for ever ({@link Shaper.strand}). */
  stranded = false;

  constructor(
    private readonly shaper: ShaperState,
    private readonly client: Socket<unknown>,
  ) {
    this.openedAt = shaper.clock.now();
    this.clientSink = new Sink(client, bytes => shaper.written('down', bytes));
  }

  /** Dials the upstream; client bytes that arrive first wait for it. */
  async connect(): Promise<void> {
    try {
      this.upstream = await Bun.connect({
        hostname: this.shaper.options.upstream.hostname,
        port: this.shaper.options.upstream.port,
        socket: {
          open: () => undefined,
          data: (_socket, data) => this.offer('down', new Uint8Array(data)),
          drain: () => this.upstreamSink?.drain(),
          close: () => this.finish('down'),
          error: () => this.kill(),
        },
      });
    } catch {
      this.kill();
      return;
    }
    if (this.dead) {
      this.upstream.terminate();
      return;
    }
    this.upstreamSink = new Sink(this.upstream, bytes => this.shaper.written('up', bytes));
    for (const bytes of this.waiting.splice(0)) this.upstreamSink.write(bytes);
  }

  /** Bytes from the client (`up`) or from the upstream (`down`) enter their queue. */
  offer(direction: Direction, bytes: Uint8Array): void {
    if (this.dead) return;
    const state = this.shaper;
    state.count(direction, bytes.length);
    const profile = state.profile;
    const now = state.clock.now();
    // The handshake: the client's first bytes cannot leave before SYN → SYN-ACK → ACK has taken one RTT.
    const arrival = direction === 'up' ? Math.max(now, this.openedAt + profile.rttMs) : now;
    const { state: next, departures } = schedule(this.link[direction], profile, arrival, bytes.length, state.random);
    this.link[direction] = next;
    for (const part of departures) {
      // A profile switch can hand a later segment an EARLIER release (it left a slow link, then a fast one): TCP is a stream,
      // so nothing is let out before what was already queued ahead of it.
      const releaseAt = Math.max(this.lastRelease[direction], part.releaseAt);
      this.lastRelease[direction] = releaseAt;
      this.inFlight[direction].push({ releaseAt, bytes: bytes.subarray(part.offset, part.offset + part.size) });
    }
    this.arm(direction);
  }

  /**
   * ONE timer per direction, always on the queue head. A timer that wakes before the head is due (a runtime may wake a
   * little early) finds nothing to release and arms again for what is left, so the head is never left without a wakeup.
   */
  private arm(direction: Direction): void {
    const head = this.inFlight[direction][0];
    if (this.wakeups[direction] !== undefined || head === undefined) return;
    const timer = this.later(head.releaseAt - this.shaper.clock.now(), () => {
      this.wakeups[direction] = undefined;
      this.release(direction);
      this.arm(direction);
    });
    this.wakeups[direction] = timer;
  }

  /** Delivers, in order, every queued segment whose time has come. */
  private release(direction: Direction): void {
    const queue = this.inFlight[direction];
    const now = this.shaper.clock.now();
    while (queue.length > 0 && (queue[0] as { releaseAt: number }).releaseAt <= now + 1) {
      const next = queue.shift() as { bytes: Uint8Array };
      this.deliver(direction, next.bytes);
    }
  }

  private deliver(direction: Direction, bytes: Uint8Array): void {
    if (this.dead || this.stranded || this.shaper.stops(direction)) return;
    if (direction === 'up') {
      if (this.upstreamSink === undefined) this.waiting.push(bytes);
      else this.upstreamSink.write(bytes);
    } else this.clientSink?.write(bytes);
  }

  /** A side closed: the other side closes once what was already in its queue has been delivered. */
  finish(from: Direction): void {
    if (this.dead) return;
    const wait = Math.max(0, this.lastRelease[from] - this.shaper.clock.now());
    this.later(wait + 1, () => {
      if (this.dead || this.stranded || this.shaper.stops(from)) return;
      this.dead = true;
      this.clear();
      (from === 'up' ? this.upstream : this.client)?.end();
      (from === 'up' ? this.client : this.upstream)?.end();
      this.shaper.pipes.delete(this);
    });
  }

  /** A reset: both sides at once, nothing delivered. */
  kill(): void {
    if (this.dead && !this.shaper.pipes.has(this)) return;
    this.dead = true;
    this.clear();
    this.client.terminate();
    this.upstream?.terminate();
    this.shaper.pipes.delete(this);
  }

  drainClient(): void {
    this.clientSink?.drain();
  }

  private later(ms: number, run: () => void): unknown {
    const clock = this.shaper.clock;
    const timer = clock.setTimeout(
      () => {
        this.timers.delete(timer);
        run();
      },
      Math.max(0, ms),
    );
    this.timers.add(timer);
    return timer;
  }

  private clear(): void {
    for (const timer of this.timers) this.shaper.clock.clearTimeout(timer);
    this.timers.clear();
  }
}

/** Everything one shaper shares across its connections. */
class ShaperState {
  profile: LinkProfile;
  blackedOut: 'none' | 'both' | 'down' = 'none';
  /** Whether `direction` is stopped now. */
  stops(direction: Direction): boolean {
    return this.blackedOut === 'both' || (this.blackedOut === 'down' && direction === 'down');
  }
  readonly random: () => number;
  readonly clock: ShaperClock;
  readonly pipes = new Set<Pipe>();
  private bytes = { up: 0, down: 0, upWritten: 0, downWritten: 0, connections: 0 };
  constructor(readonly options: ShaperOptions) {
    this.profile = options.profile;
    this.random = options.random ?? Math.random;
    this.clock = options.clock ?? REAL_CLOCK;
  }
  count(direction: Direction, size: number): void {
    this.bytes[direction] += size;
  }
  /** Bytes a socket took: `up` to the upstream, `down` to the client. */
  written(direction: Direction, size: number): void {
    this.bytes[direction === 'up' ? 'upWritten' : 'downWritten'] += size;
  }
  accepted(): void {
    this.bytes.connections += 1;
  }
  counters(): ByteCounters {
    return { ...this.bytes };
  }
  reset(): void {
    this.bytes = { up: 0, down: 0, upWritten: 0, downWritten: 0, connections: 0 };
  }
}

/** Starts a shaper in front of `options.upstream`. */
export const startShaper = (options: ShaperOptions): Shaper => {
  const state = new ShaperState(options);
  const pipeOf = new WeakMap<Socket<unknown>, Pipe>();
  const listener: TCPSocketListener<unknown> = Bun.listen({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    socket: {
      open(socket) {
        const pipe = new Pipe(state, socket);
        pipeOf.set(socket, pipe);
        state.pipes.add(pipe);
        state.accepted();
        void pipe.connect();
      },
      data(socket, data) {
        pipeOf.get(socket)?.offer('up', new Uint8Array(data));
      },
      drain(socket) {
        pipeOf.get(socket)?.drainClient();
      },
      close(socket) {
        pipeOf.get(socket)?.finish('up');
      },
      error(socket) {
        pipeOf.get(socket)?.kill();
      },
    },
  });
  return {
    label: options.label,
    port: listener.port,
    setProfile: profile => {
      state.profile = profile;
    },
    profile: () => state.profile,
    blackout: (direction = 'both') => {
      state.blackedOut = direction;
    },
    endBlackout: () => {
      for (const pipe of [...state.pipes]) pipe.kill();
      state.blackedOut = 'none';
    },
    strand: () => {
      for (const pipe of state.pipes) pipe.stranded = true;
      state.blackedOut = 'none';
    },
    counters: () => state.counters(),
    resetCounters: () => state.reset(),
    openConnections: () => state.pipes.size,
    stop: () => {
      for (const pipe of [...state.pipes]) pipe.kill();
      listener.stop(true);
    },
  };
};
