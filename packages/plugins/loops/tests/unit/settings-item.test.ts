import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { settingsItem } from '../../daemon/lib/items/settings-item.ts';

/**
 * ONE item per unreadable file and per BREAKAGE, against the real behaviour of Asks (a stub that keeps a raiseKey for life, as the daemon's
 * does): raised once however many looks, closed by itself when the file reads well, raised again when it breaks again, never again for a
 * breakage that was put away, and still one after a daemon start.
 */
const open = async (asks: ReturnType<StubAsksV2Store['view']>) =>
  (await asks.find({ keyPrefix: 'loops.settings:', state: ['open'] })).rows;

test('one item for one file however many looks; closed when it reads well', async () => {
  const asks = new StubAsksV2Store().view('loops');
  const reconcile = settingsItem({ asks: () => asks });
  for (let look = 0; look < 5; look += 1) await reconcile(['loops.yaml']);
  expect(await open(asks)).toHaveLength(1);
  await reconcile([]);
  expect(await open(asks)).toHaveLength(0);
});

test('breaks, is repaired, breaks again: a SECOND item is told, never a silence and never one every look', async () => {
  const asks = new StubAsksV2Store().view('loops');
  const reconcile = settingsItem({ asks: () => asks });
  await reconcile(['loops.yaml']);
  await reconcile([]);
  await reconcile(['loops.yaml']);
  for (let look = 0; look < 5; look += 1) await reconcile(['loops.yaml']);
  expect(await open(asks)).toHaveLength(1);
  const all = await asks.find({ keyPrefix: 'loops.settings:', state: ['open', 'dismissed', 'answered', 'archived'] });
  expect(all.rows).toHaveLength(2);
});

test('put away while the file is still broken: not raised again; a later breakage is', async () => {
  const asks = new StubAsksV2Store().view('loops');
  const reconcile = settingsItem({ asks: () => asks });
  await reconcile(['loops.yaml']);
  const [item] = await open(asks);
  if (item === undefined) throw new Error('no item');
  await asks.close(item.id, { reason: 'dismissed' }, { requestId: 'put-away' });
  for (let look = 0; look < 5; look += 1) await reconcile(['loops.yaml']);
  expect(await open(asks)).toHaveLength(0);
  await reconcile([]);
  await reconcile(['loops.yaml']);
  expect(await open(asks)).toHaveLength(1);
});

test('a daemon start while the file is broken: still one item', async () => {
  const asks = new StubAsksV2Store().view('loops');
  await settingsItem({ asks: () => asks })(['loops.yaml']);
  await settingsItem({ asks: () => asks })(['loops.yaml']);
  expect(await open(asks)).toHaveLength(1);
});

test('two files are two items; fixing one closes only that one', async () => {
  const asks = new StubAsksV2Store().view('loops');
  const reconcile = settingsItem({ asks: () => asks });
  await reconcile(['loops.yaml', 'loop-projects/x.yaml']);
  expect(await open(asks)).toHaveLength(2);
  await reconcile(['loop-projects/x.yaml']);
  expect(await open(asks)).toHaveLength(1);
});

test('a project file that is still broken keeps its item open although no run asks for it; repaired, it closes', async () => {
  const asks = new StubAsksV2Store().view('loops');
  let broken = true;
  const reconcile = settingsItem({ asks: () => asks, broken: file => file === 'loop-projects/x.yaml' && broken });
  await reconcile(['loop-projects/x.yaml']);
  for (let look = 0; look < 10; look += 1) await reconcile([]);
  expect(await open(asks)).toHaveLength(1);
  broken = false;
  await reconcile([]);
  expect(await open(asks)).toHaveLength(0);
});

test('nothing is asked while nothing is raised and nothing was, except once after a daemon start', async () => {
  const stub = new StubAsksV2Store().view('loops');
  let calls = 0;
  const counted = Object.create(stub) as typeof stub;
  counted.find = (async (q: never) => (calls++, await stub.find(q))) as typeof stub.find;
  const reconcile = settingsItem({ asks: () => counted });
  await reconcile([]);
  const first = calls;
  expect(first).toBeGreaterThan(0);
  for (let look = 0; look < 20; look += 1) await reconcile([]);
  expect(calls).toBe(first);
});
