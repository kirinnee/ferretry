/**
 * The pieces the link shaper's TCP tests share (`tests/unit/bad-network/` for what does not depend on the clock,
 * `tests/perf/bad-network/` for what does): an echo upstream on loopback, a shaper in front of it, and a client that
 * records when each chunk arrived. Everything it opens is closed by `stopAll`.
 */
import { type LinkProfile, type Shaper, type ShaperClock, startShaper } from '../../../../scripts/test/shaper/index.ts';

/**
 * A clock a test drives by hand: nothing fires until `advanceTo` or `fireNext` says so, so a timer that wakes EARLY is a
 * line in a test, not luck.
 */
export const fakeClock = () => {
  let time = 0;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: ShaperClock = {
    now: () => time,
    setTimeout: (run, ms) => {
      next += 1;
      timers.set(next, { at: time + ms, run });
      return next;
    },
    clearTimeout: handle => void timers.delete(handle as number),
  };
  const earliest = (): [number, { at: number; run: () => void }] | undefined =>
    [...timers.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
  return {
    clock,
    now: (): number => time,
    /** Timers still waiting. */
    pending: (): number => timers.size,
    /** When the earliest waiting timer is due. */
    nextDue: (): number | undefined => earliest()?.[1].at,
    /** Moves the time to `at` WITHOUT firing anything. */
    setTime: (at: number): void => {
      time = at;
    },
    /** Fires the earliest waiting timer now, whatever time it asked for: an early wake. */
    fireNext: (): void => {
      const first = earliest();
      if (first === undefined) return;
      timers.delete(first[0]);
      first[1].run();
    },
    /** Moves the time to `at` and fires, in due order, every timer due by then (and any it arms that is due too). */
    advanceTo: (at: number): void => {
      time = at;
      for (let first = earliest(); first !== undefined && first[1].at <= time; first = earliest()) {
        timers.delete(first[0]);
        first[1].run();
      }
    },
  };
};

export const total = (received: readonly { size: number }[]): number =>
  received.reduce((sum, part) => sum + part.size, 0);

/** Polls `until` every 5 ms, at most `ms` of 5 ms steps. */
export const waitUntil = async (until: () => boolean, ms: number): Promise<void> => {
  for (let step = 0; step < ms / 5; step += 1) {
    if (until()) return;
    await Bun.sleep(5);
  }
  throw new Error(`waited ${ms} ms`);
};

export interface Dialled {
  readonly socket: Awaited<ReturnType<typeof Bun.connect>>;
  readonly received: { at: number; size: number }[];
  closed(): boolean;
}

export const shaperHarness = () => {
  const stops: (() => void)[] = [];
  return {
    stopAll: (): void => {
      for (const stop of stops.splice(0)) stop();
    },
    /** An echo upstream; `seen` collects the size of every chunk it receives. */
    echo: (seen: number[] = []): { port: number } => {
      const server = Bun.listen({
        hostname: '127.0.0.1',
        port: 0,
        socket: {
          open: () => undefined,
          data: (socket, data) => {
            seen.push(data.length);
            socket.write(data);
          },
        },
      });
      stops.push(() => server.stop(true));
      return { port: server.port };
    },
    shaped: (upstreamPort: number, link: LinkProfile, clock?: ShaperClock): Shaper => {
      const shaper = startShaper({
        label: 'test',
        upstream: { hostname: '127.0.0.1', port: upstreamPort },
        profile: link,
        ...(clock === undefined ? {} : { clock }),
      });
      stops.push(() => shaper.stop());
      return shaper;
    },
    /** A client of `port` that records when each chunk arrived. */
    dial: async (port: number): Promise<Dialled> => {
      const received: { at: number; size: number }[] = [];
      let closed = false;
      const socket = await Bun.connect({
        hostname: '127.0.0.1',
        port,
        socket: {
          data: (_socket, data) => void received.push({ at: performance.now(), size: data.length }),
          close: () => {
            closed = true;
          },
          error: () => {
            closed = true;
          },
        },
      });
      stops.push(() => socket.end());
      return { socket, received, closed: () => closed };
    },
  };
};
