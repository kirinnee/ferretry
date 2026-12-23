/**
 * The reminder zone over the kernel's REAL state port and a real temp folder: a stored zone, a fresh install, a damaged
 * file (fails closed to "no zone", never written over) and the failures a port can throw.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { REMINDER_ZONE_STATE } from '../../../contract/index.ts';
import { StateReminderZone } from '../../../daemon/adapters/usage/state-reminder-zone.ts';
import manifest from '../../../manifest.ts';

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function disk(options: { readonly file?: string; readonly over?: Partial<StatePort> } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ferretry-usage-zone-'));
  homes.push(home);
  const real = state.createStatePort({
    home,
    pluginId: 'usage',
    files: manifest.data.state,
    fs: state.createNodeHostFs(),
  });
  const path = join(home, 'state', 'usage', 'reminder-zone.json');
  if (options.file !== undefined) {
    await real.write(REMINDER_ZONE_STATE, { timeZone: 'America/Denver' });
    await writeFile(path, options.file);
  }
  const port: StatePort = { ...real, ...options.over };
  return { port, real, path, on: () => new StateReminderZone(port, () => 'Europe/Berlin') };
}

test('the host zone answers on a fresh install until a device reports; one report is kept in state', async () => {
  const d = await disk();
  const zone = d.on();
  expect(await zone.current()).toBe('Europe/Berlin');
  await zone.report('Asia/Tokyo');
  expect(await zone.current()).toBe('Asia/Tokyo');
  await zone.report('Asia/Tokyo');
  expect(JSON.parse(await readFile(d.path, 'utf8'))).toMatchObject({ timeZone: 'Asia/Tokyo' });
  expect(await d.on().current()).toBe('Asia/Tokyo');
});

test('a stored zone survives a restart, and the same report writes nothing', async () => {
  const d = await disk();
  await d.on().report('America/Denver');
  const before = await readFile(d.path, 'utf8');
  const restarted = d.on();
  expect(await restarted.current()).toBe('America/Denver');
  await restarted.report('America/Denver');
  expect(await readFile(d.path, 'utf8')).toBe(before);
});

test('a damaged file fails closed to no zone, is never written over, and a report in this run answers from memory', async () => {
  for (const garbage of ['{ not json', '{"timeZone": 7}', '']) {
    const d = await disk({ file: garbage });
    const zone = d.on();
    expect(await zone.current()).toBeUndefined();
    await zone.report('Asia/Tokyo');
    expect(await zone.current()).toBe('Asia/Tokyo');
    expect(await readFile(d.path, 'utf8')).toBe(garbage);
    expect(await d.on().current()).toBeUndefined();
  }
});

test('a port that cannot read or look at the file is damage too: no zone', async () => {
  const unreadable = await disk({
    over: {
      read: async () => {
        throw new Error('io');
      },
    },
  });
  expect(await unreadable.on().current()).toBeUndefined();
  const unlookable = await disk({
    over: {
      version: async () => {
        throw new Error('io');
      },
    },
  });
  expect(await unlookable.on().current()).toBeUndefined();
  const refused = await disk({ over: { read: async () => ({ ok: false, error: { code: 'invalid' } }) as never } });
  expect(await refused.on().current()).toBeUndefined();
});

test('any other write failure is the caller’s to see', async () => {
  const d = await disk({
    over: {
      write: async () => {
        throw new Error('disk full');
      },
    },
  });
  await expect(d.on().report('Asia/Tokyo')).rejects.toThrow('disk full');
});

test('reported() is only what a device reported: never the host zone, never a damaged file', async () => {
  const fresh = (await disk()).on();
  expect(await fresh.current()).toBe('Europe/Berlin');
  expect(await fresh.reported()).toBeUndefined();
  expect(fresh.reportedNow()).toBeUndefined();
  await fresh.report('Asia/Singapore');
  expect(await fresh.reported()).toBe('Asia/Singapore');
  expect(fresh.reportedNow()).toBe('Asia/Singapore');

  const kept = await disk();
  await kept.on().report('America/Los_Angeles');
  const restarted = kept.on();
  expect(restarted.reportedNow()).toBeUndefined();
  expect(await restarted.reported()).toBe('America/Los_Angeles');
  expect(restarted.reportedNow()).toBe('America/Los_Angeles');

  const damaged = (await disk({ file: '{ not json' })).on();
  expect(await damaged.reported()).toBeUndefined();
  expect(damaged.reportedNow()).toBeUndefined();
});
