/** The launch ledger on a real database: private, complete across pages, and never read as empty when it cannot be read. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalWorkerDb, SELF_CALLER, type LocalWorkerDb } from '@ferretry/kernel/worker-db';
import { fixedClock } from '@ferretry/kernel/testing';
import { ENDED_KEPT, LAUNCH_LEDGER_FILE, LAUNCH_SCHEMA, launchLedger } from '../../../tail/adapters/launch-ledger.ts';
import type { LaunchEntry } from '../../../tail/lib/starts.ts';

let folder = '';
let open: LocalWorkerDb[] = [];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'launch-ledger-'));
});
afterEach(async () => {
  for (const db of open.splice(0)) db.close();
  await rm(folder, { recursive: true, force: true });
});

function database(): LocalWorkerDb {
  const opened = openLocalWorkerDb({
    file: join(folder, LAUNCH_LEDGER_FILE),
    schema: LAUNCH_SCHEMA,
    clock: fixedClock(),
  });
  if (!opened.ok) throw new Error('not opened');
  open.push(opened.value);
  return opened.value;
}

const entry = (state: LaunchEntry['state'], launch = 1): LaunchEntry => ({
  launch,
  digest: 'd',
  state,
  folder: 'work',
});

describe('the launch ledger', () => {
  test('is empty before anything, keeps the last write of each ferret in a 0600 file, across an open', async () => {
    const first = database();
    const ledger = launchLedger(first, SELF_CALLER);
    expect(await ledger.all()).toEqual(new Map());
    await ledger.put('a', entry('starting'));
    await ledger.put('b', { ...entry('failed'), sentence: 'no runner' });
    await ledger.put('a', entry('running'));
    await ledger.put('a', { ...entry('running'), prompt: 'unknown' });
    first.close();
    open = [];
    // The one written last comes last.
    expect([...(await launchLedger(database(), SELF_CALLER).all())]).toEqual([
      ['b', { ...entry('failed'), sentence: 'no runner' }],
      ['a', { ...entry('running'), prompt: 'unknown' }],
    ]);
    expect((await stat(join(folder, LAUNCH_LEDGER_FILE))).mode & 0o777).toBe(0o600);
  });

  test('reads more than one page, and keeps the newest ended launches and every one that runs', async () => {
    const ledger = launchLedger(database(), SELF_CALLER);
    await ledger.put('live', entry('running'));
    for (let index = 0; index <= ENDED_KEPT; index += 1) await ledger.put(`ended-${String(index)}`, entry('stopped'));
    const all = await ledger.all();
    expect(all.size).toBe(ENDED_KEPT + 1);
    expect(all.get('live')).toEqual(entry('running'));
    expect(all.get('ended-0')).toBeUndefined();
    // Pruned, but never forgotten: its start number is still taken, so a replay cannot run it again.
    expect(await ledger.forgotten('ended-0')).toBe(1);
    expect(await ledger.forgotten('ended-1')).toBeUndefined();
    expect(await ledger.forgotten('live')).toBeUndefined();
    await ledger.put('new', entry('starting'));
    // Only what runs or is starting, however many have ended.
    expect([...(await ledger.live()).keys()]).toEqual(['live', 'new']);
    expect([...all.keys()].at(-1)).toBe(`ended-${String(ENDED_KEPT)}`);
  });

  test('has one id, made once and kept across an open; another ledger has another', async () => {
    const first = database();
    const id = await launchLedger(first, SELF_CALLER).id();
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await launchLedger(first, SELF_CALLER).id()).toBe(id);
    first.close();
    expect(await launchLedger(database(), SELF_CALLER).id()).toBe(id);
  });

  test('has no id to give when the database cannot be read or will not write one', async () => {
    const unread = launchLedger({ page: async () => ({ ok: false }), mutate: async () => ({ ok: true }) }, SELF_CALLER);
    await expect(unread.id()).rejects.toThrow('could not be read');
    const readonly = launchLedger(
      { page: async () => ({ ok: true, value: [] }), mutate: async () => ({ ok: false }) },
      SELF_CALLER,
    );
    await expect(readonly.id()).rejects.toThrow('could not be written');
    const lost = launchLedger(
      { page: async () => ({ ok: true, value: [] }), mutate: async () => ({ ok: true }) },
      SELF_CALLER,
    );
    await expect(lost.id()).rejects.toThrow('could not be named');
  });

  test('fails, never answering empty, when the database gives no rows', async () => {
    const down = launchLedger({ page: async () => ({ ok: false }), mutate: async () => ({ ok: false }) }, SELF_CALLER);
    await expect(down.all()).rejects.toThrow('could not be read');
    await expect(down.live()).rejects.toThrow('could not be read');
    await expect(down.put('a', entry('starting'))).rejects.toThrow('could not be written');
  });
});
