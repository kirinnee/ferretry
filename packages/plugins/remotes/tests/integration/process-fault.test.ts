import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SocketLike } from '@ferretry/app';
import { linkDialer } from '../../agent/dial.ts';
import { loadIdentity } from '../../agent/key-file.ts';
import { stayConnected } from '../../agent/reconnect.ts';
import {
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  FrameLink,
  type HostFrame,
  HostFrameSchema,
  type WorkerFrame,
  WorkerFrameSchema,
} from '../../contract/index.ts';
import { registerWorker } from '../support/register-worker.ts';
import { RELAY_ORIGIN, workerMachine } from '../support/worker-machine.ts';

const until = async (what: string, ready: () => boolean): Promise<void> => {
  for (let spin = 0; spin < 600; spin += 1) {
    if (ready()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`never happened: ${what}`);
};

/**
 * A PROCESS PROTOCOL FAULT ON THE WORKER, over a real daemon and rendezvous: the daemon sends bytes the worker's channel framing
 * cannot read. The worker must not stay linked with a processes lane that can never work again: the session ends, the daemon
 * drops the worker, and the loop dials a fresh link that serves the next browser.
 */
describe('a worker whose processes lane faults', () => {
  test('ends its session, is dropped by the daemon, and a fresh dial serves again', async () => {
    const machine = await workerMachine();
    const root = mkdtempSync(join(tmpdir(), 'fyw-fault-'));
    const directory = join(root, 'worker');
    try {
      await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, directory);
      const deviceId = loadIdentity(directory)?.deviceId ?? '';
      const seen = { served: 0, ends: [] as string[], heard: [] as HostFrame[][] };
      const stop = new AbortController();
      const dial = linkDialer({
        directory,
        discoverRelay: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
        openSocket: url => machine.bridge.openSocket(url) as unknown as SocketLike,
        after: () => undefined,
        timer: (delay, run) => {
          const handle = setTimeout(run, delay);
          return () => clearTimeout(handle);
        },
        name: 'build box',
        offers: ['browser'],
        now: Date.now,
        serve: lane => {
          seen.served += 1;
          const heard: HostFrame[] = [];
          seen.heard.push(heard);
          const frames = new FrameLink<HostFrame, WorkerFrame>(lane, HostFrameSchema);
          frames.onFrame(frame => heard.push(frame));
          frames.onEnd(why => seen.ends.push(why));
          return () => frames.close();
        },
      });
      const run = stayConnected({
        signal: stop.signal,
        dial,
        sleep: async () => undefined,
        random: () => 0,
        say: () => undefined,
      });
      await until('the first link', () => seen.served === 1 && machine.registry.get(deviceId) !== undefined);
      expect(seen.served).toBe(1);

      // The daemon's lane carries a length-1 frame whose body is not JSON: the worker's framing refuses it.
      machine.registry
        .get(deviceId)
        ?.lane('processes')
        .write(new Uint8Array([0, 0, 0, 1, 0x78]));
      await until('the worker leaving', () => seen.ends.length === 1);
      expect(seen.ends[0]).toBe('The other side sent a message the link could not read.');
      await until('a fresh link', () => seen.served === 2 && machine.registry.get(deviceId) !== undefined);

      // The fresh link serves: a frame the daemon sends on it reaches the new reader, not the dead one.
      const frame: HostFrame = { t: 'close', ch: 1 };
      const daemonSide = machine.registry.get(deviceId)?.lane('processes');
      const out = new FrameLink<WorkerFrame, HostFrame>(
        daemonSide as NonNullable<typeof daemonSide>,
        WorkerFrameSchema,
      );
      out.send(frame);
      await until('the frame on the fresh link', () => (seen.heard[1]?.length ?? 0) === 1);
      expect(seen.heard[1]).toEqual([frame]);
      expect(seen.heard[0]).toEqual([]);

      stop.abort();
      await run;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * THE PHONES LANE IS SERVED BY THE DIALLER, AND ITS FAULT IS THE LINK'S FAULT: `linkDialer` hands the phones lane and the offers
 * the hello made to `servePhones`, stops what it returned when the link ends, and a lane that closes while the link is up ends the
 * link and a fresh dial serves again. Taking the `servePhones` line, or the lane-fault line, out of `agent/dial.ts` turns this red.
 */
describe('a worker whose phones lane faults', () => {
  test('is handed the lane and the offers, and the link ends when the lane does; the old serve is stopped', async () => {
    const machine = await workerMachine();
    const root = mkdtempSync(join(tmpdir(), 'fyw-phones-fault-'));
    const directory = join(root, 'worker');
    try {
      await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, directory);
      const deviceId = loadIdentity(directory)?.deviceId ?? '';
      const seen = { served: [] as { offers: readonly string[] }[], stopped: 0 };
      const stop = new AbortController();
      const dial = linkDialer({
        directory,
        discoverRelay: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
        openSocket: url => machine.bridge.openSocket(url) as unknown as SocketLike,
        after: () => undefined,
        timer: (delay, run) => {
          const handle = setTimeout(run, delay);
          return () => clearTimeout(handle);
        },
        name: 'build box',
        offers: ['browser'],
        now: Date.now,
        servePhones: (lane, offers) => {
          seen.served.push({ offers });
          // What the real lane server does with a frame it cannot read: the lane is closed.
          const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
          lane.onData(run => {
            if (!reader.feed(run).ok) lane.close();
          });
          return () => {
            seen.stopped += 1;
          };
        },
      });
      const run = stayConnected({
        signal: stop.signal,
        dial,
        sleep: async () => undefined,
        random: () => 0,
        say: () => undefined,
      });
      await until('the first link', () => seen.served.length === 1 && machine.registry.get(deviceId) !== undefined);
      expect(seen.served[0]?.offers).toEqual(['browser']);

      // The daemon's phones lane carries a frame the worker's reader refuses: the lane closes, so the link ends and is dialled again.
      machine.registry
        .get(deviceId)
        ?.lane('phones')
        .write(new Uint8Array([0, 0, 0, 1, 0x78]));
      await until('a fresh link', () => seen.served.length === 2);
      expect(seen.stopped).toBeGreaterThanOrEqual(1);
      stop.abort();
      await run;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
