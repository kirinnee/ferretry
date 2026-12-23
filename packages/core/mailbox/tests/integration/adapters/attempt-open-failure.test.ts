import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttemptResult, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { createMemoryHostFs } from '../../../../kernel/host/state/memory-fs.ts';
import { createNodeHostFs } from '../../../../kernel/host/state/host-fs.ts';
import { createStatePort } from '../../../../kernel/host/state/state-port.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

const home = '/invented';
const request: TailDeliveryRequest = {
  ferretId: 'invented-ferret',
  sendId: 'invented-send',
  n: 1,
  channel: 'typed',
  text: 'Invented words.',
};
const handed: SendEntry = {
  sendId: request.sendId,
  text: request.text,
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1_000) }],
};

/** One ledger over one disk that stays; `faults` says which step fails right now. */
function world() {
  const disk = createMemoryHostFs();
  const faults = { purge: 'known' as 'known' | 'unknown' | 'done', read: false, durable: false, salt: '' };
  const warnings: string[] = [];
  const state = createStatePort({
    home,
    pluginId: 'mailbox',
    files: [AttemptsFile],
    fs: {
      ...disk,
      readTail: async (...args) => {
        if (faults.read) throw new Error(`invented read failure${faults.salt}`);
        return await disk.readTail(...args);
      },
      makeDurable: async (...args) => {
        if (faults.durable) throw new Error('invented durability failure');
        return await disk.makeDurable(...args);
      },
    },
    changed: () => {},
  });
  /** A new set of stores is a restart of the daemon: nothing is remembered but the disk. */
  const restart = () =>
    new AttemptStores({
      state,
      purgeDone: async () => (faults.purge === 'unknown' ? undefined : faults.purge === 'done'),
      yieldToLoop: async () => {},
      warn: value => warnings.push(value),
    });
  return { faults, warnings, restart };
}

test('a ledger that could not be opened says which step failed, once for each step', async () => {
  const w = world();
  const stores = w.restart();
  w.faults.purge = 'unknown';
  await expect(stores.open('a')).rejects.toThrow('purge status is not known yet');
  await expect(stores.open('a')).rejects.toThrow('purge status is not known yet');
  w.faults.purge = 'done';
  await expect(stores.open('a')).rejects.toThrow('the ferret is purged');
  w.faults.purge = 'known';
  w.faults.durable = true;
  await expect(stores.open('a')).rejects.toThrow('invented durability failure');
  w.faults.durable = false;
  w.faults.read = true;
  await expect(stores.open('a')).rejects.toThrow('invented read failure');
  // The same step failing again with other words (a temp file name, say) is a repeat, not a new line.
  w.faults.salt = ' of temp file 2';
  await expect(stores.open('a')).rejects.toThrow('invented read failure of temp file 2');
  expect(w.warnings).toEqual([
    'the attempt ledger for a could not be read (its purge status is not known yet); its Tail sends and purge stay closed',
    'the attempt ledger for a could not be read (the ferret is purged); its Tail sends and purge stay closed',
    'the attempt ledger for a could not be read (its file name could not be made durable: invented durability failure); its Tail sends and purge stay closed',
    expect.stringContaining('invented read failure'),
  ]);
  w.faults.read = false;
  expect(await (await stores.open('a')).snapshot()).toMatchObject({ entries: [] });
});

test('a failed read of the ledger never lets a message be typed twice', async () => {
  const w = world();
  let typed = 0;
  const answer: AttemptResult = { result: 'acked', key: 'invented-key' };
  const delivery = (stores: AttemptStores) =>
    ledgerDelivery({
      owns: async () => true,
      open: async ferret => await stores.open(ferret),
      delivery: start => ({
        deliver: async asked => {
          await start(asked);
          typed += 1;
          return answer;
        },
      }),
    });
  // The attempt was handed before the restart, and nothing was typed yet.
  await (await w.restart().open(request.ferretId)).put(handed);

  // After a restart whose read fails, every kind of failure answers "unknown" and types nothing, however often it is asked.
  const stores = w.restart();
  const executor = delivery(stores);
  const breaks: readonly (readonly [() => void, () => void])[] = [
    [() => (w.faults.read = true), () => (w.faults.read = false)],
    [() => (w.faults.durable = true), () => (w.faults.durable = false)],
    [() => (w.faults.purge = 'unknown'), () => (w.faults.purge = 'known')],
  ];
  for (const [break_, mend] of breaks) {
    break_();
    for (let at = 0; at < 3; at += 1) expect(await executor.deliver(request)).toMatchObject({ result: 'unknown' });
    mend();
  }
  expect(typed).toBe(0);

  // The next access works, and the one attempt is typed once.
  expect(await executor.deliver(request)).toEqual(answer);
  expect(typed).toBe(1);

  // Another failed read, and another restart after it: the durable mark of the typing is what is read, so nothing is typed again.
  w.faults.read = true;
  const failing = delivery(w.restart());
  expect(await failing.deliver(request)).toMatchObject({ result: 'unknown' });
  w.faults.read = false;
  expect(await failing.deliver(request)).toMatchObject({ result: 'unknown' });
  expect(await delivery(w.restart()).deliver(request)).toMatchObject({ result: 'unknown' });
  expect(typed).toBe(1);
});

test('many ferrets opened at once on a real disk, before their file exists, are all read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attempt-open-'));
  try {
    const state = createStatePort({
      home: root,
      pluginId: 'mailbox',
      files: [AttemptsFile],
      fs: createNodeHostFs(),
      changed: () => {},
    });
    const warnings: string[] = [];
    const stores = new AttemptStores({
      state,
      purgeDone: async () => false,
      yieldToLoop: async () => {},
      warn: value => warnings.push(value),
    });
    const names = Array.from({ length: 120 }, (_, at) => `ferret-${at}`);
    const opened = await Promise.allSettled(
      names.flatMap(name => [stores.open(name), stores.open(name), stores.inUse(name)]),
    );
    const failed = opened.filter(result => result.status === 'rejected');
    expect({ failed: failed.length, warnings }).toEqual({ failed: 0, warnings: [] });
    // A write beside a first read of another ferret's file changes nothing for it.
    await Promise.all(
      names.map(async (name, at) => {
        const store = await stores.open(name);
        await store.put({ ...handed, sendId: `send-${at}` });
        expect(
          (
            await (
              await new AttemptStores({
                state,
                purgeDone: async () => false,
                yieldToLoop: async () => {},
                warn: () => {},
              }).open(name)
            ).snapshot()
          ).entries,
        ).toHaveLength(1);
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
