import { expect, test } from 'bun:test';
import { targetWorld } from '../support/target.ts';
import { world } from '../support/world.ts';
import { RelocateRefused } from '../../daemon/lib/relocation.ts';
import { ImportOutcomes } from '../../daemon/lib/import-outcomes.ts';
import { runOnMemoryGit } from '../support/memory-git.ts';

runOnMemoryGit();

test('a full receipt book refuses before work, never evicts a pending import, and frees finished receipts at expiry', async () => {
  let now = 0;
  const receipts = new ImportOutcomes(() => now);
  const received = {
    ferretId: 'b1',
    folder: '/synthetic/moved',
    movedFrom: { daemonId: `fy_daemon_${'a'.repeat(43)}`, ferretId: 'a1' },
  };
  let finish!: (result: typeof received) => void;
  const pending = receipts.run(
    'pending',
    'device:phone',
    async () =>
      await new Promise<typeof received>(done => {
        finish = done;
      }),
  );
  for (let index = 1; index < 128; index += 1)
    await receipts.run(`offer-${index}`, 'device:phone', async () => received);
  let ran = false;
  await expect(
    receipts.run('overflow', 'device:phone', async () => {
      ran = true;
      return received;
    }),
  ).rejects.toMatchObject({ code: 'import_busy' });
  expect(ran).toBe(false);
  expect(receipts.get('pending', 'device:phone')).toEqual({ state: 'pending' });
  expect(receipts.get('offer-1', 'device:phone')).toEqual({ state: 'imported', received });
  expect(() => receipts.get('pending', 'device:other')).toThrow('another device');
  now += 2 * 60 * 60_000;
  receipts.expire();
  expect(receipts.get('pending', 'device:phone')).toEqual({ state: 'pending' });
  expect(receipts.get('offer-1', 'device:phone')).toBeUndefined();
  await expect(receipts.run('after-expiry', 'device:phone', async () => received)).resolves.toEqual(received);
  finish(received);
  await pending;
  expect(receipts.get('pending', 'device:phone')).toEqual({ state: 'imported', received });
});

test('only the original holder can learn an import outcome; replay still refuses without another start', async () => {
  const a = await world();
  const b = await targetWorld({}, a.fixture.remote);
  const transfer = await b.carry(a);
  expect(b.importer.outcome(transfer.offerId)).toEqual({ state: 'not-started' });
  expect(() => b.importer.outcome(transfer.offerId, 'device:other')).toThrow('another device');
  const request = { header: transfer.header, sourceDaemonId: a.sourceIdentity.daemonId };
  const imported = await b.importer.import(transfer.offerId, request);
  expect(b.importer.outcome(transfer.offerId)).toEqual({ state: 'imported', received: imported });
  expect(() => b.importer.outcome(transfer.offerId, 'device:other')).toThrow('another device');
  await expect(b.importer.import(transfer.offerId, request)).rejects.toBeInstanceOf(RelocateRefused);
  expect(b.started).toHaveLength(1);
  b.now += 2 * 60 * 60_000;
  b.importer.expire();
  expect(() => b.importer.outcome(transfer.offerId)).toThrow('no such offer');
  await expect(b.importer.import(transfer.offerId, request)).rejects.toBeInstanceOf(RelocateRefused);
  expect(b.started).toHaveLength(1);
});

test('a refused import stays refused after reconnect; its offer can never become not-started again', async () => {
  const a = await world();
  const b = await targetWorld({ start: 'refuse' }, a.fixture.remote);
  const transfer = await b.carry(a);
  await expect(
    b.importer.import(transfer.offerId, {
      header: transfer.header,
      sourceDaemonId: a.sourceIdentity.daemonId,
    }),
  ).rejects.toBeInstanceOf(RelocateRefused);
  expect(() => b.importer.outcome(transfer.offerId)).toThrow('refused by the harness');
  expect(() => b.importer.outcome(transfer.offerId, 'device:other')).toThrow('another device');
  expect(b.started).toHaveLength(1);
});
