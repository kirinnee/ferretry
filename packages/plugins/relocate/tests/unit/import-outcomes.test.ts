import { expect, test } from 'bun:test';
import { targetWorld } from '../support/target.ts';
import { world } from '../support/world.ts';
import { RelocateRefused } from '../../daemon/lib/relocation.ts';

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
