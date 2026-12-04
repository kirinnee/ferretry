/**
 * The pieces the link shaper's TCP tests share (`tests/unit/bad-network/` for what does not depend on the clock,
 * `tests/perf/bad-network/` for what does): an echo upstream on loopback, a shaper in front of it, and a client that
 * records when each chunk arrived. Everything it opens is closed by `stopAll`.
 */
import { type LinkProfile, type Shaper, startShaper } from '../../../../scripts/test/shaper/index.ts';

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
    shaped: (upstreamPort: number, link: LinkProfile): Shaper => {
      const shaper = startShaper({
        label: 'test',
        upstream: { hostname: '127.0.0.1', port: upstreamPort },
        profile: link,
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
