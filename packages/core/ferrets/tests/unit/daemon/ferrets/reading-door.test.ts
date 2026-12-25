import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { AccountingTranscriptBytes, FerretRecord } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

// FerretsApi.reading: the read-only door to a transcript. For a held ferret it gives the very members `harness` gives; for an
// archived one it builds them from the record on disk and puts nothing into the registry (docs/session-archive.md).

const BYTES = new TextEncoder().encode('{"a":1}\n{"b":2}\n');

/** The fixture ferret, archived: out of memory, its record only on "disk" (what `archivedRecord` answers). */
function archivedFixture(patch: Partial<FerretRecord> = {}) {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const record: FerretRecord = { ...f.registry.get(f.id)!, ...patch };
  let reads = 0;
  Object.assign(f.service.core.ports, {
    archivedRecord: async (): Promise<FerretRecord | undefined> => {
      reads += 1;
      return record;
    },
  });
  expect(f.registry.evict(f.id)).toBe(true);
  expect(f.registry.get(f.id)).toBeUndefined();
  return { ...f, record, reads: () => reads };
}

describe('an ARCHIVED ferret', () => {
  test('is read from its record on disk, and nothing is put into the registry', async () => {
    const f = archivedFixture();
    const reading = (await f.service.reading(f.id))!;
    const handle = await reading.transcriptBytes!();
    expect(handle?.size).toBe(BYTES.length);
    expect(await handle!.read(0, 7)).toEqual(BYTES.slice(0, 7));
    expect(f.registry.get(f.id)).toBeUndefined();
    expect(f.registry.lineage.isArchived(f.id)).toBe(true);
  });

  test('the record from disk gives the ferret’s creation time and its spend boundary, as a held one does', async () => {
    const f = archivedFixture({
      harnessConversation: 'fork-conversation',
      spendFrom: { conversation: 'fork-conversation', offset: 7 },
    });
    const handle: AccountingTranscriptBytes | undefined = await (await f.service.reading(f.id))!.transcriptBytes!();
    expect(handle?.spendFromOffset).toBe(7);
    expect(handle?.ownerCreatedAt).toBe(f.record.createdAt);
    // A boundary bound to ANOTHER conversation is not this one's: it bills everything, never a wrong part.
    const other = archivedFixture({
      harnessConversation: 'other-conversation',
      spendFrom: { conversation: 'fork-conversation', offset: 7 },
    });
    const bytes: AccountingTranscriptBytes | undefined = await (await other.service.reading(other.id))!
      .transcriptBytes!();
    expect(bytes?.spendFromOffset).toBeUndefined();
  });

  test('the harness the record names is the one asked (a ferret whose harness is off answers 503)', async () => {
    const f = archivedFixture();
    // The harness plugin is off: the ports know no harness under the record's key.
    Object.assign(f.service.core.ports, { harness: () => undefined });
    const reading = (await f.service.reading(f.id))!;
    await expect(reading.transcriptBytes!()).rejects.toMatchObject({ status: 503, code: 'plugin_unavailable' });
    await expect(reading.transcript.read()).rejects.toMatchObject({ status: 503, code: 'plugin_unavailable' });
  });

  test('a purged ferret is gone: the record is not even read', async () => {
    const f = archivedFixture();
    f.registry.lineage.setPurge(f.id, 'started');
    expect(await f.service.reading(f.id)).toBeUndefined();
    expect(f.reads()).toBe(0);
  });

  test('a purge that begins WHILE the record is read leaves it gone', async () => {
    const f = archivedFixture();
    Object.assign(f.service.core.ports, {
      archivedRecord: async (): Promise<FerretRecord | undefined> => {
        f.registry.lineage.setPurge(f.id, 'started');
        return f.record;
      },
    });
    expect(await f.service.reading(f.id)).toBeUndefined();
  });

  test('a purge that begins after it was opened is seen by the next read of its bytes', async () => {
    const f = archivedFixture();
    const reading = (await f.service.reading(f.id))!;
    f.registry.lineage.setPurge(f.id, 'started');
    await expect(reading.transcriptBytes!()).rejects.toBeInstanceOf(ApiError);
  });

  test('an unreadable record, and a ferret nobody knows, answer undefined', async () => {
    const f = archivedFixture();
    Object.assign(f.service.core.ports, { archivedRecord: async () => undefined });
    expect(await f.service.reading(f.id)).toBeUndefined();
    expect(await f.service.reading('nobody' as never)).toBeUndefined();
  });

  test('a ferret caller reaches only itself and its helpers: anyone else is refused 403', async () => {
    const f = archivedFixture();
    await expect(f.service.reading(f.id, 'stranger' as never)).rejects.toMatchObject({ status: 403 });
    expect(await f.service.reading(f.id, f.id)).toBeDefined();
  });
});

describe('a HELD ferret', () => {
  test('reads exactly what the harness seam reads, and the registry is untouched', async () => {
    const f = additivesFixture();
    f.harness.bytes.set(f.id, BYTES);
    f.registry.put({
      ...f.registry.get(f.id)!,
      harnessConversation: 'fork-conversation',
      spendFrom: { conversation: 'fork-conversation', offset: 7 },
    });
    const seam = (await f.service.harness(f.id))!;
    const reading = (await f.service.reading(f.id))!;
    const viaSeam: AccountingTranscriptBytes | undefined = await seam.transcriptBytes!();
    const viaReading: AccountingTranscriptBytes | undefined = await reading.transcriptBytes!();
    expect({ ...viaReading, file: undefined, read: undefined, stat: undefined, close: undefined }).toEqual({
      ...viaSeam,
      file: undefined,
      read: undefined,
      stat: undefined,
      close: undefined,
    });
    expect(viaReading?.spendFromOffset).toBe(7);
    expect(Object.keys(reading).sort()).toEqual(['innerAgents', 'transcript', 'transcriptBytes']);
  });

  test('a caller that may not touch it is refused 403, and an off harness answers 503', async () => {
    const f = additivesFixture();
    await expect(f.service.reading(f.id, 'stranger' as never)).rejects.toMatchObject({ status: 403 });
    Object.assign(f.service.core.ports, { harness: () => undefined });
    const reading = (await f.service.reading(f.id))!;
    await expect(reading.transcriptBytes!()).rejects.toMatchObject({ status: 503, code: 'plugin_unavailable' });
  });

  test('an unknown ferret is undefined', async () => {
    const f = additivesFixture();
    expect(await f.service.reading('nobody' as never)).toBeUndefined();
  });

  test('a harness that offers entries only gets no bytes member, held or archived', async () => {
    const f = additivesFixture();
    (f.harness as { transcriptBytes?: unknown }).transcriptBytes = undefined;
    const held = (await f.service.reading(f.id))!;
    expect(held.transcriptBytes).toBeUndefined();
    expect(held.transcript).toBeDefined();
    const archived = archivedFixture();
    (archived.harness as { transcriptBytes?: unknown }).transcriptBytes = undefined;
    expect((await archived.service.reading(archived.id))!.transcriptBytes).toBeUndefined();
  });
});
