/**
 * AN EVENT FOR A SESSION THAT DOES NOT EXIST MAKES NO SESSION (the v4 ghost-session incident, 2026-12-05).
 *
 * v4's memory watcher noted an event on a session that had gone; the append made its folder (a journal and no config),
 * and the next walk of every session threw on it, so every start failed. `append` now refuses such a session with an
 * answer (never a throw: a loop that notes an event on each of many sessions must reach the next), and a walk that does
 * meet a half-made folder skips it and goes on.
 */
import { describe, expect, test } from 'bun:test';
import { FerretHistoryFiles } from '../../../contract/index.ts';
import { StorageSessionAncestry } from '../../../daemon/adapters/session/provenance/storage-session-ancestry.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { createSessionEvent, encodeSessionEvent } from '../../../daemon/lib/storage/journal.ts';
import {
  memoryStorage,
  type RecordingLog,
  SESSION_STORE_FILES,
  sessionConfig,
  sessionState,
  T0,
} from '../../support/daemon/storage.ts';

const LIVE = parseSessionId('ghost-live');
const GONE = parseSessionId('ghost-gone');
const OTHER_GONE = parseSessionId('ghost-gone-too');

async function withLiveSession() {
  const made = await memoryStorage();
  await made.storage.writeConfig(LIVE, sessionConfig(LIVE));
  await made.storage.writeState(LIVE, sessionState(LIVE));
  return made;
}

describe('append to a session that does not exist', () => {
  test('answers undefined, makes no folder and no index row, and says so once in the log', async () => {
    const { storage, folder, log } = await withLiveSession();

    const first = await storage.append(GONE, 'memory.note', { why: 'oom' });
    const second = await storage.append(GONE, 'memory.note', { why: 'oom again' });

    expect(first).toBeUndefined();
    expect(second).toBeUndefined();
    expect(folder.raw(FerretHistoryFiles, GONE)).toBeUndefined();
    expect(await storage.sessionIdsOnDisk()).toEqual([LIVE]);
    expect(storage.listSessions().map(session => session.id)).toEqual([LIVE]);
    expect(
      (log as RecordingLog).lines.filter(line => line.message.includes('the session does not exist')),
    ).toHaveLength(1);
  });

  test('never throws up through a loop that serves other sessions: the live ones are still noted', async () => {
    const { storage } = await withLiveSession();
    const heard: string[] = [];
    storage.subscribeEvents(event => heard.push(`${event.sessionId}:${event.type}`));

    const answers = [];
    for (const id of [GONE, LIVE, OTHER_GONE, LIVE]) answers.push(await storage.append(id, 'limit.note', {}));

    expect(answers.map(answer => answer?.sequence)).toEqual([undefined, 1, undefined, 2]);
    expect(heard).toEqual([`${LIVE}:limit.note`, `${LIVE}:limit.note`]);
    expect(await storage.sessionIdsOnDisk()).toEqual([LIVE]);
  });
});

describe('a walk that meets a half-made folder (a journal of one event and no config)', () => {
  test('skips it: the spawn ancestry still proves the live session, the rebuild finishes and the live session reads', async () => {
    const { storage, folder } = await withLiveSession();
    // What the v4 incident left behind, planted directly: the append that made it is now refused.
    const half = encodeSessionEvent(createSessionEvent(GONE, 0, T0, 'memory.note', {}));
    await folder.port(SESSION_STORE_FILES).append(FerretHistoryFiles, half, GONE);
    await storage.rebuildIndex();
    expect(storage.listSessions().map(session => session.id)).toContain(GONE);

    const snapshot = await new StorageSessionAncestry(storage, () => []).snapshot();

    expect(snapshot.get(LIVE)).toEqual({ id: LIVE });
    expect(() => snapshot.get(GONE)).toThrow(/disappeared while its spawn ancestry was being read/u);
    await expect(storage.rebuildIndex()).resolves.toBeDefined();
    expect(await storage.readConfig(LIVE)).toBeDefined();
  });
});
