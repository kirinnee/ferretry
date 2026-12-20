import { expect, test } from 'bun:test';
import { FerretFiles, FerretsPort, type FerretId } from '../../contract/index.ts';
import {
  archiveWorld,
  finishFerret,
  HOUR_MS,
  pass,
  startFerret,
  tickArchive,
} from '../support/daemon/archive-world.ts';

test('the real retention read keeps archived figures even without a record, then proves the real purge gone', async () => {
  const { h } = await archiveWorld({ afterHours: 24 });
  try {
    const id = await startFerret(h, 'retention-fixture');
    const api = h.provided(FerretsPort);
    await finishFerret(h, id);
    await pass(h, 25 * HOUR_MS);
    expect(await api.retentionStanding(id)).toBe('present');
    await tickArchive(h);
    expect(await api.retentionStanding(id)).toBe('present');
    // A damaged/missing archived record cannot authorize removal: the lineage still owns the identity.
    h.state('ferrets').files.delete(FerretFiles.path.replace('*', id));
    expect(await api.get(id)).toBeUndefined();
    expect(await api.retentionStanding(id)).toBe('present');
    expect(await h.retention.remove('ferret', id)).toEqual({ done: true });
    expect(await api.retentionStanding(id)).toBe('gone');
    expect(await api.retentionStanding('never-created' as FerretId)).toBe('gone');
  } finally {
    await h.stop();
  }
});
