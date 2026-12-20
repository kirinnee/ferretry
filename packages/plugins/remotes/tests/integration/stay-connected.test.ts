import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SocketLike } from '@ferretry/app';
import { linkDialer } from '../../agent/dial.ts';
import { loadIdentity } from '../../agent/key-file.ts';
import { stayConnected } from '../../agent/reconnect.ts';
import { registerWorker } from '../support/register-worker.ts';
import { RELAY_ORIGIN, workerMachine } from '../support/worker-machine.ts';

/**
 * `fyw run` AGAINST A REAL DAEMON: the worker's own dialer and loop, the app's own session transport, a real rendezvous and Access's
 * real pairing service. The key is the one `fyw register` saved; nothing here hands the worker a key any other way.
 */

type Machine = Awaited<ReturnType<typeof workerMachine>>;

const until = async (what: string, ready: () => boolean): Promise<void> => {
  for (let spin = 0; spin < 600; spin += 1) {
    if (ready()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`never happened: ${what}`);
};

async function enrolled(machine: Machine): Promise<{ directory: string; cleanup: () => void }> {
  const root = mkdtempSync(join(tmpdir(), 'fyw-run-'));
  const directory = join(root, 'worker');
  await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, directory);
  return { directory, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function worker(machine: Machine, directory: string, sleep: (ms: number) => Promise<void> = async () => undefined) {
  const stop = new AbortController();
  const seen = { dials: 0, linked: 0, waits: [] as number[], said: [] as string[] };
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
    onLinked: () => {
      seen.linked += 1;
    },
  });
  const ended = stayConnected({
    signal: stop.signal,
    dial: async () => {
      seen.dials += 1;
      return await dial();
    },
    sleep: async delay => {
      seen.waits.push(delay);
      await sleep(delay);
    },
    random: () => 0,
    say: line => void seen.said.push(line),
  });
  return { seen, ended, stop };
}

describe('fyw run against a real daemon', () => {
  test('the worker links, and when the rendezvous goes away under it, it comes back by itself', async () => {
    const machine = await workerMachine();
    const { directory, cleanup } = await enrolled(machine);
    try {
      let back: Promise<void> | undefined;
      const run = worker(machine, directory, async () => {
        back ??= machine.rendezvous.returns();
        await back;
      });
      await until('the first link', () => run.seen.linked === 1);
      expect(machine.registry.list()).toMatchObject([
        { id: loadIdentity(directory)?.deviceId, name: 'build box', capabilities: ['browser'] },
      ]);

      await machine.rendezvous.goesAway();
      await until('the second link', () => run.seen.linked === 2);
      expect(run.seen.dials).toBeGreaterThanOrEqual(2);
      expect(run.seen.waits[0]).toBe(500);
      expect(run.seen.said[0]).toContain('Dialling again');
      expect(machine.registry.list()).toHaveLength(1);

      run.stop.abort();
      expect((await run.ended).kind).toBe('stopped');
    } finally {
      cleanup();
    }
  });

  test('removed in the app while connected: the worker stops for good, with a sentence, and never dials again', async () => {
    const machine = await workerMachine();
    const { directory, cleanup } = await enrolled(machine);
    try {
      const run = worker(machine, directory);
      await until('the link', () => run.seen.linked === 1);
      await machine.revoke(loadIdentity(directory)?.deviceId ?? '');
      const end = await run.ended;
      expect(end.kind).toBe('revoked');
      expect(end.sentence).toContain('removed in the app');
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(run.seen.dials).toBe(1);
      expect(run.seen.waits).toEqual([]);
      expect(machine.registry.list()).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test('removed while this machine was off: the first dial after boot is refused and the worker stops for good', async () => {
    const machine = await workerMachine();
    const { directory, cleanup } = await enrolled(machine);
    try {
      await machine.service.revokeDevice(loadIdentity(directory)?.deviceId ?? '');
      const run = worker(machine, directory);
      const end = await run.ended;
      expect(end.kind).toBe('revoked');
      expect(run.seen.dials).toBe(1);
      expect(run.seen.linked).toBe(0);
    } finally {
      cleanup();
    }
  });
});
