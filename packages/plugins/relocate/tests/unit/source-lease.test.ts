import { describe, expect, test } from 'bun:test';
import { RELOCATE_TRANSFER_IDLE_MS, RELOCATE_TRANSFER_MAX_MS } from '../../contract/index.ts';
import { FERRET } from '../support/fake-ferrets.ts';
import { world } from '../support/world.ts';
import { runOnMemoryGit } from '../support/memory-git.ts';

runOnMemoryGit();

const refusal = async (work: () => unknown) => {
  try {
    await work();
  } catch (error) {
    return error as Error & { code?: string; status?: number };
  }
  throw new Error('expected a refusal');
};

describe('the source holds an export as long as chunks keep being fetched', () => {
  test('each fetched chunk renews the lease, so a slow relayed transfer outlives the old fifteen minutes', async () => {
    const w = await world();
    const result = await w.relocation.export(FERRET, (await w.offer()).offer);
    for (let step = 0; step < 4; step += 1) {
      w.now += RELOCATE_TRANSFER_IDLE_MS - 60_000;
      w.relocation.chunk(result.exportId, 0);
    }
    expect(w.now - Date.parse('2026-11-27T12:00:00.000Z')).toBeGreaterThan(30 * 60_000);
    const done = await w.relocation.complete(result.exportId, {
      to: { daemonId: w.targetIdentity.daemonId, ferretId: 'f-on-b' },
    });
    expect(done.movedTo.ferretId).toBe('f-on-b');
  });

  test('a fetched chunk is never fetched past the transfer ceiling', async () => {
    const w = await world();
    const result = await w.relocation.export(FERRET, (await w.offer()).offer);
    let elapsed = 0;
    while (elapsed + 9 * 60_000 < RELOCATE_TRANSFER_MAX_MS) {
      w.now += 9 * 60_000;
      elapsed += 9 * 60_000;
      w.relocation.chunk(result.exportId, 0);
    }
    w.now += 9 * 60_000;
    expect(await refusal(() => w.relocation.chunk(result.exportId, 0))).toMatchObject({ code: 'export_unknown' });
  });

  test('an export nobody fetches from is forgotten after the idle lease and the ferret runs again', async () => {
    const w = await world();
    const result = await w.relocation.export(FERRET, (await w.offer()).offer);
    w.now += RELOCATE_TRANSFER_IDLE_MS + 1_000;
    await w.relocation.expire();
    expect(w.ferrets.calls).toContain('resume');
    expect(await refusal(() => w.relocation.chunk(result.exportId, 0))).toMatchObject({ code: 'export_unknown' });
  });
});

describe('an export belongs to the device that made it', () => {
  test('another device can neither fetch a chunk nor complete the move', async () => {
    const w = await world();
    const result = await w.relocation.export(FERRET, (await w.offer()).offer, 'device:phone-a');
    expect(await refusal(() => w.relocation.chunk(result.exportId, 0, 'device:phone-b'))).toMatchObject({
      status: 403,
      code: 'wrong_device',
    });
    const to = { daemonId: w.targetIdentity.daemonId, ferretId: 'f-on-b' };
    expect(await refusal(() => w.relocation.complete(result.exportId, { to }, 'device:phone-b'))).toMatchObject({
      code: 'wrong_device',
    });
    // the owner's own device still can: nothing above changed the export
    expect(w.relocation.chunk(result.exportId, 0, 'device:phone-a').length).toBeGreaterThan(0);
    expect((await w.relocation.complete(result.exportId, { to }, 'device:phone-a')).movedTo.ferretId).toBe('f-on-b');
    expect(await refusal(() => w.relocation.complete(result.exportId, { to }, 'device:phone-b'))).toMatchObject({
      code: 'wrong_device',
    });
    expect((await w.relocation.complete(result.exportId, { to }, 'device:phone-a')).movedTo.ferretId).toBe('f-on-b');
  });

  test('after the move completed its chunks are gone: a replay finds nothing', async () => {
    const w = await world();
    const result = await w.relocation.export(FERRET, (await w.offer()).offer, 'device:phone-a');
    await w.relocation.complete(
      result.exportId,
      {
        to: { daemonId: w.targetIdentity.daemonId, ferretId: 'f-on-b' },
      },
      'device:phone-a',
    );
    expect(await refusal(() => w.relocation.chunk(result.exportId, 0, 'device:phone-a'))).toMatchObject({
      status: 404,
      code: 'export_unknown',
    });
  });
});
