import { describe, expect, test } from 'bun:test';
import type { TestHost } from '@ferretry/kernel/testing';
import {
  archiveWorld,
  finishFerret,
  HOUR_MS,
  pass,
  startFerret,
  tickArchive,
} from '../../../support/daemon/archive-world.ts';

/**
 * `GET /v1/events?sessionId=` through the real daemon index wiring (`followableFerret` over the live registry and
 * `DaemonStorage.findSession`): an archived ferret is followed as today's `findSession` allowed, a ferret nobody holds is
 * a 404. What is archived is the lineage index's to say (CORE-20b), so the archived ferret here is a real one, archived by
 * the retention pass, and read back by a restarted daemon.
 */

const follow = async (h: TestHost, sessionId: string) => await h.socket('/v1/events', { query: { sessionId } });

describe('GET /v1/events following an archived ferret', () => {
  test('an archived ferret is accepted, a live one too, and an id nobody holds is a 404 not-found', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const archivedId = await startFerret(h, 'oak');
    await finishFerret(h, archivedId);
    const liveId = await startFerret(h, 'lead');
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);

    const archived = await follow(h, archivedId);
    expect(archived.response).toBeUndefined();
    expect(archived.handler).toBeDefined();
    expect((await follow(h, liveId)).response).toBeUndefined();
    const ghost = await follow(h, 'ghost');
    expect(ghost.response?.status).toBe(404);
    expect(ghost.response?.json<{ code: string }>().code).toBe('not-found');
    expect((await follow(h, 'mi4zzz-00000000')).response?.status).toBe(404);
    await h.stop();
  });

  test('a restarted daemon reads the archive back from the lineage index and still accepts the archived ferret', async () => {
    const { h } = await archiveWorld({ afterHours: 24 });
    const archivedId = await startFerret(h, 'oak');
    await finishFerret(h, archivedId);
    await pass(h, 25 * HOUR_MS);
    await tickArchive(h);

    const again = await h.restart();

    const archived = await follow(again, archivedId);
    expect(archived.response).toBeUndefined();
    expect(archived.handler).toBeDefined();
    await again.stop();
  });
});
