import { describe, expect, test } from 'bun:test';
import {
  RELOCATE_CHUNK_BYTES,
  RELOCATE_MAX_BUNDLE_BYTES,
  RELOCATE_TRANSFER_IDLE_MS,
  RELOCATE_TRANSFER_MAX_MS,
} from '../../contract/index.ts';
import { RelocateRefused } from '../../daemon/lib/relocation.ts';
import { git, makeRepository } from '../support/real-git.ts';
import { hostile } from '../support/hostile.ts';
import { targetWorld } from '../support/target.ts';

const refusal = async (work: Promise<unknown> | (() => unknown)): Promise<RelocateRefused> => {
  try {
    await (typeof work === 'function' ? work() : work);
  } catch (error) {
    if (error instanceof RelocateRefused) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

/** A target holding a sealed bundle of several chunks that nobody has begun to carry. */
async function sealedBundle() {
  const fixture = makeRepository();
  const t = await targetWorld({}, fixture.remote);
  const head = git(t.repo, 'rev-parse', 'HEAD').trim();
  const made = await hostile(t, { head, chunkBytes: 64, upload: false });
  expect(made.chunks.length).toBeGreaterThan(3);
  const begin = () => t.importer.begin(made.offerId, { header: made.header, sourceDaemonId: made.sourceDaemonId });
  return { t, made, begin };
}

describe('an interrupted transfer resumes from the last good chunk', () => {
  test('the target says which chunks it holds, only the missing ones are sent, and the move completes', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    const half = Math.floor(made.chunks.length / 2);
    for (const [index, chunk] of made.chunks.entries())
      if (index < half) await t.importer.receive(made.offerId, index, chunk);

    // The carrier drops here. A new session asks what the target holds.
    const status = t.importer.status(made.offerId);
    expect(status.have).toEqual(Array.from({ length: half }, (_, index) => index));
    expect(status.of).toBe(made.chunks.length);

    // The same header again (a lost answer, then a retry) is the same transfer and keeps what it holds.
    expect((await begin()).have).toEqual(status.have);
    for (const [index, chunk] of made.chunks.entries())
      if (!status.have.includes(index)) await t.importer.receive(made.offerId, index, chunk);

    const done = await t.importer.import(made.offerId, made.request);
    expect(done.ferretId).toBeDefined();
    expect(t.started.length).toBe(1);
  });

  test('the offer lives as long as the transfer, not five minutes: each good chunk renews it, up to the ceiling', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    // Six minutes in (the old offer window is gone), and every few minutes a chunk keeps arriving.
    let sent = 0;
    for (const [index, chunk] of made.chunks.entries()) {
      t.now += RELOCATE_TRANSFER_IDLE_MS - 60_000;
      await t.importer.receive(made.offerId, index, chunk);
      sent += 1;
    }
    expect(sent).toBeGreaterThan(3);
    expect(t.now - Date.parse('2026-11-27T12:00:00.000Z')).toBeGreaterThan(6 * 60_000);
    expect((await t.importer.import(made.offerId, made.request)).ferretId).toBeDefined();
  });

  test('an idle transfer is forgotten after ten minutes, key and chunks with it', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    await t.importer.receive(made.offerId, 0, made.chunks[0] as Uint8Array);
    expect(RELOCATE_TRANSFER_IDLE_MS).toBe(10 * 60_000);
    t.now += RELOCATE_TRANSFER_IDLE_MS - 1_000;
    expect(t.importer.status(made.offerId).have).toEqual([0]);
    t.now += 2_000;
    expect(await refusal(() => t.importer.status(made.offerId))).toMatchObject({ status: 404, code: 'offer_unknown' });
    expect(await refusal(t.importer.receive(made.offerId, 1, made.chunks[1] as Uint8Array))).toMatchObject({
      code: 'offer_unknown',
    });
    // The slot is free again: another move can be received here.
    expect((await t.offers.open()).offerId).not.toBe(made.offerId);
  });

  test('a transfer never outlives its two-hour ceiling, however many chunks keep arriving', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    const first = made.chunks[0] as Uint8Array;
    // One chunk every nine minutes keeps the idle lease alive...
    let elapsed = 0;
    while (elapsed + 9 * 60_000 < RELOCATE_TRANSFER_MAX_MS) {
      t.now += 9 * 60_000;
      elapsed += 9 * 60_000;
      await t.importer.receive(made.offerId, 0, first);
    }
    // ...until the ceiling, which no chunk can move.
    t.now += 9 * 60_000;
    expect(await refusal(t.importer.receive(made.offerId, 0, first))).toMatchObject({ code: 'offer_unknown' });
  });

  test('cancelling forgets the key and the chunks at once, and the offer cannot be used again', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    await t.importer.receive(made.offerId, 0, made.chunks[0] as Uint8Array);
    t.importer.cancel(made.offerId);
    expect(await refusal(() => t.importer.status(made.offerId))).toMatchObject({ code: 'offer_spent' });
    expect(await refusal(t.importer.receive(made.offerId, 1, made.chunks[1] as Uint8Array))).toMatchObject({
      code: 'offer_spent',
    });
    expect(await refusal(t.importer.import(made.offerId, made.request))).toMatchObject({ code: 'offer_spent' });
    expect(t.started).toEqual([]);
  });
});

describe('a chunk is checked against the offer as it arrives', () => {
  test('a tampered chunk is refused at upload and never kept', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    const bad = (made.chunks[1] as Uint8Array).slice();
    bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 1;
    expect(await refusal(t.importer.receive(made.offerId, 1, bad))).toMatchObject({
      status: 400,
      code: 'chunk_refused',
    });
    expect(t.importer.status(made.offerId).have).toEqual([]);
  });

  test('a chunk spliced to another place in the same transfer is refused', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    expect(await refusal(t.importer.receive(made.offerId, 2, made.chunks[1] as Uint8Array))).toMatchObject({
      code: 'chunk_refused',
    });
    expect(t.importer.status(made.offerId).have).toEqual([]);
  });

  test('a chunk of another transfer is refused, even at the same place', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    const other = await sealedBundle();
    expect(await refusal(t.importer.receive(made.offerId, 0, other.made.chunks[0] as Uint8Array))).toMatchObject({
      code: 'chunk_refused',
    });
    expect(t.importer.status(made.offerId).have).toEqual([]);
  });

  test('no chunk is kept before the transfer has begun, or past its last index', async () => {
    const { t, made, begin } = await sealedBundle();
    expect(await refusal(t.importer.receive(made.offerId, 0, made.chunks[0] as Uint8Array))).toMatchObject({
      code: 'transfer_not_begun',
    });
    await begin();
    expect(
      await refusal(t.importer.receive(made.offerId, made.chunks.length, made.chunks[0] as Uint8Array)),
    ).toMatchObject({
      code: 'chunk_index',
    });
  });

  test('a chunk that is empty or larger than a chunk can be is refused before it is opened', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    expect(await refusal(t.importer.receive(made.offerId, 0, new Uint8Array(0)))).toMatchObject({ code: 'chunk_size' });
    expect(await refusal(t.importer.receive(made.offerId, 0, new Uint8Array(RELOCATE_CHUNK_BYTES + 65)))).toMatchObject(
      {
        code: 'chunk_size',
      },
    );
    expect(t.importer.status(made.offerId).have).toEqual([]);
  });

  test('a signed header that claims more chunks than a move can have is refused when the transfer begins', async () => {
    const fixture = makeRepository();
    const t = await targetWorld({}, fixture.remote);
    const head = git(t.repo, 'rev-parse', 'HEAD').trim();
    // one byte per chunk: the (genuinely signed) bundle has far more chunks than the cap allows
    const made = await hostile(t, { head, chunkBytes: 1, upload: false });
    expect(made.chunks.length).toBeGreaterThan(Math.ceil(RELOCATE_MAX_BUNDLE_BYTES / RELOCATE_CHUNK_BYTES) + 1);
    expect(
      await refusal(t.importer.begin(made.offerId, { header: made.header, sourceDaemonId: made.sourceDaemonId })),
    ).toMatchObject({ status: 400, code: 'chunk_index' });
  });

  test('a second, different header cannot take over a transfer that has begun', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    const other = await sealedBundle();
    expect(
      await refusal(
        t.importer.begin(made.offerId, { header: other.made.header, sourceDaemonId: other.made.sourceDaemonId }),
      ),
    ).toMatchObject({ code: 'transfer_bound' });
  });

  test('the import must present the very header the chunks were sent for', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    for (const [index, chunk] of made.chunks.entries()) await t.importer.receive(made.offerId, index, chunk);
    const other = await sealedBundle();
    expect(
      await refusal(
        t.importer.import(made.offerId, { header: other.made.header, sourceDaemonId: other.made.sourceDaemonId }),
      ),
    ).toMatchObject({ status: 400, code: 'bundle_refused' });
    expect(t.started).toEqual([]);
  });

  test('a replay after the move completed finds the offer spent and nothing is kept', async () => {
    const { t, made, begin } = await sealedBundle();
    await begin();
    for (const [index, chunk] of made.chunks.entries()) await t.importer.receive(made.offerId, index, chunk);
    await t.importer.import(made.offerId, made.request);
    expect(await refusal(t.importer.receive(made.offerId, 0, made.chunks[0] as Uint8Array))).toMatchObject({
      code: 'offer_spent',
    });
    expect(await refusal(begin())).toMatchObject({ code: 'offer_spent' });
    expect(await refusal(t.importer.import(made.offerId, made.request))).toMatchObject({ code: 'offer_spent' });
    expect(t.started.length).toBe(1);
  });
});

describe('a transfer belongs to the device that opened it', () => {
  test('another device can neither begin, feed, read, cancel nor spend it', async () => {
    const fixture = makeRepository();
    const t = await targetWorld({}, fixture.remote);
    const head = git(t.repo, 'rev-parse', 'HEAD').trim();
    const offerOwner = 'device:phone-a';
    const intruder = 'device:phone-b';
    const made = await hostile(t, { head, chunkBytes: 64, upload: false });
    // `hostile` opens its offer as the host; open a device's own instead
    t.offers.cancel(made.offerId);
    const mine = await t.offers.open(offerOwner);
    expect(mine.offerId).not.toBe(made.offerId);
    const forbidden = { code: 'wrong_device', status: 403 };
    expect(
      await refusal(
        t.importer.begin(mine.offerId, { header: made.header, sourceDaemonId: made.sourceDaemonId }, intruder),
      ),
    ).toMatchObject(forbidden);
    expect(await refusal(() => t.importer.status(mine.offerId, intruder))).toMatchObject(forbidden);
    expect(await refusal(t.importer.receive(mine.offerId, 0, made.chunks[0] as Uint8Array, intruder))).toMatchObject(
      forbidden,
    );
    expect(await refusal(() => t.importer.cancel(mine.offerId, intruder))).toMatchObject(forbidden);
    expect(await refusal(t.importer.import(mine.offerId, made.request, intruder))).toMatchObject(forbidden);
    // the owner's offer is untouched by every one of those
    t.importer.cancel(mine.offerId, offerOwner);
  });
});
