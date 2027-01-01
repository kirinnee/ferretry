import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SocketLike } from '@ferretry/app';
import { linkDialer } from '../../agent/dial.ts';
import { stayConnected } from '../../agent/reconnect.ts';
import type { ByteLink } from '../../contract/index.ts';
import { until } from '../support/real-worker.ts';
import { registerWorker } from '../support/register-worker.ts';
import { RELAY_ORIGIN, workerMachine } from '../support/worker-machine.ts';

/**
 * A WORKER'S LINE OVER THE RENDEZVOUS THAT SHIPS, with a clock the test moves. The rendezvous ends a socket it had no ping of for 45 s: when
 * another computer arrives, and by itself every four minutes. Nothing but a ping counts there, as on the real one.
 */
async function held() {
  const machine = await workerMachine();
  const root = mkdtempSync(join(tmpdir(), 'fyw-held-'));
  const directory = join(root, 'worker');
  await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, directory);
  const { bridge } = machine;
  bridge.answersPings = true;
  const clock = { now: 0 };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const stop = new AbortController();
  const seen = { links: 0, lanes: [] as ByteLink[], ended: 0 };
  const dial = linkDialer({
    directory,
    discoverRelay: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
    openSocket: url => bridge.openSocket(url) as unknown as SocketLike,
    after: () => undefined,
    // Short waits are the pipe's own and run by themselves; the long ones are what this file is about.
    timer: (delay, run) => {
      if (delay < 1_000) {
        const handle = setTimeout(run, delay);
        return () => clearTimeout(handle);
      }
      const timer = { at: clock.now + delay, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    name: 'office-box',
    offers: ['browser'],
    serve: lane => {
      seen.lanes.push(lane);
      return () => {
        seen.ended += 1;
      };
    },
    now: () => clock.now,
    onLinked: () => {
      seen.links += 1;
    },
  });
  const running = stayConnected({
    signal: stop.signal,
    dial,
    sleep: async () => undefined,
    random: () => 0,
    say: () => undefined,
  });
  await until('the link', () => seen.links === 1);
  return {
    bridge,
    seen,
    /** Time goes on for the worker and the rendezvous, `each` after every five seconds of it. */
    pass: async (seconds: number, each: () => void = () => undefined) => {
      for (let gone = 0; gone < seconds; gone += 5) {
        clock.now += 5_000;
        bridge.passes(5_000);
        for (const timer of timers.filter(({ live, at }) => live && at <= clock.now)) {
          timer.live = false;
          timer.run();
        }
        each();
        await bridge.settle();
      }
    },
    close: async () => {
      stop.abort();
      await running;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe('the line of a worker', () => {
  test.each(['silent', 'talking'] as const)(
    'a %s one outlives an arrival after a minute and the rendezvous’ own sweep',
    async how => {
      const line = await held();
      try {
        // Output is no sign of life there, so a worker that talks all the time is in the same place as a silent one.
        const talk = () => {
          if (how === 'talking') seen.lanes[0]?.write(new Uint8Array([0]));
        };
        const { bridge, seen } = line;
        await line.pass(60, talk);
        await bridge.somebodyArrives();
        await line.pass(240, talk);
        await bridge.sweeps();
        await line.pass(30, talk);
        expect([seen.links, seen.ended]).toEqual([1, 0]);
      } finally {
        await line.close();
      }
    },
    60_000,
  );

  test('a relay that says nothing any more without an end: the worker notices within a minute, ends what it served and links again', async () => {
    const line = await held();
    try {
      const { bridge, seen } = line;
      await line.pass(30);
      bridge.silent = true;
      await line.pass(55);
      expect(seen.ended).toBe(1);
      // The dial made meanwhile heard nothing either and is given up in its own time.
      bridge.silent = false;
      await line.pass(20);
      await until('the next link', () => seen.links === 2);
    } finally {
      await line.close();
    }
  }, 60_000);
});
