import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instantFromEpochMs } from '@ferretry/std';
import { createNodeHostFs } from '../../../../kernel/host/state/host-fs.ts';
import { createStatePort } from '../../../../kernel/host/state/state-port.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import manifest from '../../../manifest.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

/**
 * THE MAILBOX'S STATE PORT AS THE HOST BUILDS IT (`manifest.data?.state`, real node fs, real port), not the in-memory double the
 * other attempt tests use: the double declares the file by hand, which is why a manifest that declared it in the wrong place
 * (top level, beside `data`) passed every test while the real port refused every attempt-ledger call.
 */
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const at = instantFromEpochMs(1_000);
const entry = (sendId: string): SendEntry => ({
  sendId,
  text: 'Invented words.',
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase: 'handed', at }],
});
async function world(done = new Set<string>()) {
  const home = await mkdtemp(join(tmpdir(), 'fy-mailbox-declared-'));
  homes.push(home);
  const port = createStatePort({
    home,
    pluginId: 'mailbox',
    files: manifest.data?.state ?? [],
    fs: createNodeHostFs(),
  });
  const warned: string[] = [];
  const stores = new AttemptStores({
    state: port,
    purgeDone: async id => done.has(id),
    yieldToLoop: async () => {},
    warn: message => warned.push(message),
  });
  return { home, port, stores, warned, done };
}

test('the manifest declares the attempt file where the host reads it, and the real port lists, appends and reads it', async () => {
  const w = await world();
  expect(await w.port.list(AttemptsFile)).toEqual([]);
  const store = await w.stores.open('fern');
  await store.put(entry('s1'));
  expect(await w.port.list(AttemptsFile)).toEqual(['fern']);
  expect((await store.snapshot()).entries.map(row => row.sendId)).toEqual(['s1']);
  expect(w.warned).toEqual([]);
});

test('a reconcile on an empty home is quiet, and a purged ferret loses its attempt file (the other keeps its own)', async () => {
  const w = await world();
  await w.stores.reconcile(new AbortController().signal);
  expect(w.warned).toEqual([]);
  for (const ferret of ['fern', 'moss']) await (await w.stores.open(ferret)).put(entry(`${ferret}-1`));
  w.done.add('fern');
  await w.stores.reconcile(new AbortController().signal);
  const kept = await stat(join(w.home, 'state', 'mailbox', 'moss', 'attempts.jsonl'));
  expect(kept.size).toBeGreaterThan(0);
  await expect(stat(join(w.home, 'state', 'mailbox', 'fern', 'attempts.jsonl'))).rejects.toThrow();
  expect(await readdir(join(w.home, 'state', 'mailbox'))).toContain('moss');
});

test('a list that fails says why, and says it once, not at every ten-minute pass', async () => {
  const w = await world();
  const failing = {
    ...w.port,
    list: async () => {
      throw new Error('the disk said no');
    },
  };
  const stores = new AttemptStores({
    state: failing as never,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn: message => w.warned.push(message),
  });
  for (let pass = 0; pass < 6; pass += 1) await stores.reconcile(new AbortController().signal);
  expect(w.warned).toEqual(['the Mailbox could not list attempt files for purge cleanup: the disk said no']);
});
