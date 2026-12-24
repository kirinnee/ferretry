import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instantFromEpochMs } from '@ferretry/std';
import { createNodeHostFs } from '../../../../kernel/host/state/host-fs.ts';
import { createStatePort } from '../../../../kernel/host/state/state-port.ts';
import manifest from '../../../manifest.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

/**
 * WHAT THE MAILBOX SAYS ABOUT A FERRET AT THE MOMENT OF A PURGE, through the real state port the host builds: a message that
 * was prepared and never handed keeps the ferret; a ferret whose every send is settled does not; a ledger that cannot be read
 * keeps it with that reason. (Before the attempt file was declared where the host reads it, every ferret read as
 * "its attempt ledger could not be read", so a purge was refused for all of them.)
 */
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const at = instantFromEpochMs(1_000);
const sent = (sendId: string, phase: 'prepared' | 'handed' | 'proven'): SendEntry => ({
  sendId,
  text: 'Invented words.',
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase, at }],
});
async function stores() {
  const home = await mkdtemp(join(tmpdir(), 'fy-mailbox-holds-'));
  homes.push(home);
  const port = createStatePort({
    home,
    pluginId: 'mailbox',
    files: manifest.data?.state ?? [],
    fs: createNodeHostFs(),
  });
  return new AttemptStores({ state: port, purgeDone: async () => false, yieldToLoop: async () => {}, warn: () => {} });
}

test('a send prepared and never handed keeps the ferret, and so does one handed and not yet answered', async () => {
  const all = await stores();
  await (await all.open('fern')).put(sent('s1', 'prepared'));
  expect(await all.inUse('fern')).toBe('a send is prepared');
  await (await all.open('moss')).put(sent('s2', 'handed'));
  expect(await all.inUse('moss')).toBe('a handed send has not answered');
});

test('a ferret whose sends are all settled, or that has none, is not held by the Mailbox', async () => {
  const all = await stores();
  await (await all.open('fern')).put(sent('s1', 'proven'));
  expect(await all.inUse('fern')).toBeUndefined();
  expect(await all.inUse('never-sent')).toBeUndefined();
});
