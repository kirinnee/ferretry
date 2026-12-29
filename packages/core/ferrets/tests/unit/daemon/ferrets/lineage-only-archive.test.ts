import { describe, expect, test } from 'bun:test';
import {
  archiveWorld,
  archived,
  finishFerret,
  HOUR_MS,
  pass,
  settle,
  startFerret,
  tickArchive,
} from '../../../support/daemon/archive-world.ts';

/**
 * CORE-20b, end to end: the lineage index is the ONLY archive record. Each test below is one behaviour `archive.json` used to
 * carry, shown over the whole daemon (a real lineage database on a worker, a restart that reads it back) and with no archive
 * document anywhere in the state folder.
 */

const ids = async (h: Parameters<typeof archived>[0]): Promise<string[]> =>
  (await archived(h)).sessions.map(view => view.config.id).sort();
const noArchiveDocument = (h: Parameters<typeof archived>[0]): boolean =>
  ![...h.state('ferrets').files.keys()].some(path => path.includes('archive.json'));

describe('the lineage index is the only archive record', () => {
  test('the archived list, its count and the name address survive a restart, and no archive.json is ever written', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const old = await startFerret(h, 'aniya');
    await finishFerret(h, old);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(noArchiveDocument(h)).toBe(true);
    expect(await ids(h)).toEqual([old]);

    await pass(h, HOUR_MS);
    const again = await h.restart();

    expect(noArchiveDocument(again)).toBe(true);
    expect(await ids(again)).toEqual([old]);
    expect((await archived(again)).count).toBe(1);
    // The name still addresses it, with no read of its documents into memory.
    expect((await again.request('GET', '/v1/ferrets/aniya')).status).toBe(200);
    expect((await again.request('GET', `/v1/ferrets/${old}`)).status).toBe(200);
    await again.stop();
  });

  test('a write brings it back for good: not archived now, not archived after a restart, and its name hold goes with the flag', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await ids(h)).toEqual([id]);

    const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
    expect(resumed.status).toBeLessThan(300);
    await settle(h);
    expect(await ids(h)).toEqual([]);

    await pass(h, HOUR_MS);
    const again = await h.restart();
    expect(await ids(again)).toEqual([]);
    expect((await again.request('GET', `/v1/ferrets/${id}`)).status).toBe(200);
    await again.stop();
  });

  test('a purge is final across a restart: reads and writes answer 410 (deleted), nothing revives the ferret, and nothing can make a boot skip reading the index', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const id = await startFerret(h, 'aniya');
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);
    expect(await ids(h)).toEqual([id]);

    // The purge goes through the ferret's own scoped sessions folder (CORE-79: an unscoped handle resolved nothing, so it
    // used to be refused after the tombstone): the tombstone, then the files, then `purge: done`.
    const removed = await h.retention.remove('ferret', id);
    expect(removed).toEqual({ done: true });
    // A purged ferret is no longer in the archive (its tombstone shares the row), and it answers 410 at once.
    expect(await ids(h)).toEqual([]);
    expect((await h.request('GET', `/v1/ferrets/${id}`)).status).toBe(410);
    expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBe(410);

    await pass(h, HOUR_MS);
    const again = await h.restart();
    // There is no purge mark and no flag to delete by hand: the boot always reads the index and finds the tombstone.
    expect((await again.request('GET', `/v1/ferrets/${id}`)).status).toBe(410);
    expect((await again.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBe(410);
    expect(await ids(again)).toEqual([]);
    await again.stop();
  });
});
