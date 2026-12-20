import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SocketLike } from '@ferretry/app';
import { advertise } from '../../agent/advertise.ts';
import { linkDialer } from '../../agent/dial.ts';
import { MAX_COUNT } from '../../contract/index.ts';
import { registerWorker } from '../support/register-worker.ts';
import { RELAY_ORIGIN, workerMachine } from '../support/worker-machine.ts';

/**
 * THE COUNT, END TO END: what a worker's adb sees → its advertisement → its hello → the real daemon's parse → the registry the
 * Machines list reads. A count past the bound is capped on the way and the worker is told, never refused.
 */

const until = async (what: string, ready: () => boolean): Promise<void> => {
  for (let spin = 0; spin < 600; spin += 1) {
    if (ready()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`never happened: ${what}`);
};

async function dialled(phones: number, said: string[]) {
  const machine = await workerMachine();
  const root = mkdtempSync(join(tmpdir(), 'fyw-count-'));
  const directory = join(root, 'worker');
  await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, directory);
  const notes: string[][] = [];
  const dial = linkDialer({
    directory,
    discoverRelay: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
    openSocket: url => machine.bridge.openSocket(url) as unknown as SocketLike,
    after: () => undefined,
    timer: (delay, run) => {
      const handle = setTimeout(run, delay);
      return () => clearTimeout(handle);
    },
    name: 'phone farm',
    offers: ['android'],
    advertise: () =>
      advertise({
        requested: ['android', 'proxy'],
        androidCount: async () => ({ count: phones }),
        say: line => said.push(line),
      }),
    now: Date.now,
    onLinked: (_daemon, heard) => void notes.push([...heard]),
  });
  const link = await dial();
  return { machine, link, notes, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('a worker count, end to end', () => {
  test('3 phones reach the list as 3, with nothing said', async () => {
    const said: string[] = [];
    const run = await dialled(3, said);
    try {
      await until('the link', () => run.machine.registry.list().length === 1);
      expect(run.machine.registry.list()[0]?.counts).toEqual({ android: 3 });
      await until('the welcome', () => run.notes.length === 1);
      expect(run.notes).toEqual([[]]);
      expect(said).toEqual([]);
    } finally {
      run.link.leave();
      run.cleanup();
    }
  });

  test('500 phones are capped at the bound by the worker, which says so; the daemon lists the bound', async () => {
    const said: string[] = [];
    const run = await dialled(500, said);
    try {
      await until('the link', () => run.machine.registry.list().length === 1);
      expect(run.machine.registry.list()[0]?.counts).toEqual({ android: MAX_COUNT });
      expect(said).toEqual([
        `Offering ${MAX_COUNT} of android: Ferretry lists at most ${MAX_COUNT} (this machine has 500).`,
      ]);
    } finally {
      run.link.leave();
      run.cleanup();
    }
  });
});
