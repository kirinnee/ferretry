import { describe, expect, it } from 'bun:test';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { realPortStorage, sessionConfig } from '../../support/daemon/storage.ts';

/**
 * The last records of a session's journal FILE (`tailRecords`) and the same with the proof that the read began at the file's start
 * (`tailRecordsReaching`), over the kernel's REAL state port on an in-memory disk: an adapter's own reads, not a fake's.
 */

const ID = parseSessionId('wren-tail');

const written = async () => {
  const world = await realPortStorage();
  await world.storage.writeConfig(ID, sessionConfig(ID, {}));
  return world;
};

describe('the last records of a session journal file', () => {
  it('serves what the index counts and what it does not, oldest first, each with its type, data and time', async () => {
    const { storage } = await written();
    await storage.append(ID, 'session.note', { n: 1 });
    await storage.appendHistory(ID, 'session.exited', { from: 'awaiting_user', status: 'failed' });

    const records = await storage.tailRecords(ID);

    const types = records.map(record => record.type);
    expect(types.indexOf('session.note')).toBeLessThan(types.indexOf('session.exited'));
    const exited = records.find(record => record.type === 'session.exited');
    expect(exited?.data).toMatchObject({ from: 'awaiting_user' });
    expect(exited?.time).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  it('is no records for a session with no journal', async () => {
    const { storage } = await realPortStorage();

    expect(await storage.tailRecords(parseSessionId('wren-none'))).toEqual([]);
  });

  it('reads only the last bytes asked for: a line the window cuts is dropped, the whole lines after it are served', async () => {
    const { storage } = await written();
    for (let n = 0; n < 40; n += 1) await storage.append(ID, 'session.note', { n, pad: 'x'.repeat(400) });

    const records = await storage.tailRecords(ID, 4_096);

    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(40);
    const last = records.at(-1)?.data as { readonly n?: number } | undefined;
    expect(last?.n).toBe(39);
  });
});

describe('the last records of a journal file with the proof that they reach its start', () => {
  it('reaches the start when the whole journal is smaller than the window', async () => {
    const { storage } = await written();
    await storage.appendHistory(ID, 'session.waiting', {});

    const read = await storage.tailRecordsReaching(ID, 64 * 1024);

    expect(read.fromStart).toBe(true);
    expect(read.records.map(record => record.type)).toContain('session.waiting');
  });

  it('does not reach the start when the journal is larger than the window', async () => {
    const { storage } = await written();
    for (let n = 0; n < 40; n += 1) await storage.append(ID, 'session.note', { n, pad: 'x'.repeat(400) });

    const read = await storage.tailRecordsReaching(ID, 4_096);

    expect(read.fromStart).toBe(false);
    expect(read.records.length).toBeGreaterThan(0);
  });

  it('reaches the start of a session that has no journal: there is nothing before the window', async () => {
    const { storage } = await realPortStorage();

    const read = await storage.tailRecordsReaching(parseSessionId('wren-none'), 4_096);

    expect(read).toEqual({ records: [], fromStart: true });
  });
});
