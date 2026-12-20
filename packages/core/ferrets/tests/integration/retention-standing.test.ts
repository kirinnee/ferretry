import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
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
    // The retention query deliberately refuses pending lineage. Its due read is the real durable commit barrier;
    // settling the fake clock alone does not await a worker's outstanding database write.
    await h.retention.due('ferret', 'archive', instantFromEpochMs(h.clock.nowMs()), 100);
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
