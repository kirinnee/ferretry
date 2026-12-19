import { describe, it } from 'bun:test';
import should from 'should';
import type { ArchiveSession } from '../../../../../daemon/lib/session/archive/policy.ts';
import {
  ARCHIVE_PASS_PAGES,
  type ArchiveCursor,
  type ArchivePage,
  SessionArchiveService,
  type SessionArchivePorts,
} from '../../../../../daemon/lib/session/archive/service.ts';

const NOW = Date.parse('2026-11-06T12:00:00.000Z');
const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();

const finished = (id: string, hours: number, overrides: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id,
  mode: 'auto',
  status: 'completed',
  finishedAt: ago(hours),
  parent: undefined,
  ...overrides,
});

/** One page with nothing after it: the due order ends here. */
const only = (roster: readonly ArchiveSession[]): ArchivePage => ({ roster, next: undefined });

function ports(sessions: readonly ArchiveSession[], kept: ReadonlyMap<string, string> = new Map()) {
  const calls = { asked: [] as string[][], archived: [] as string[][], rosters: [] as (readonly ArchiveSession[])[] };
  const port: SessionArchivePorts = {
    clock: { nowMs: () => NOW },
    sessions: async () => only(sessions),
    kept: async ids => {
      calls.asked.push([...ids]);
      return kept;
    },
    archive: async (ids, roster) => {
      calls.archived.push([...ids]);
      calls.rosters.push(roster);
      return ids.length;
    },
  };
  return { port, calls };
}

const SETTINGS = { afterMs: 24 * HOUR, passLimit: 200 };

describe('the session archive service', () => {
  it('should archive what qualifies and report what is left live', async () => {
    const { port, calls } = ports([finished('old', 72), finished('fresh', 2), finished('mid', 30)]);

    const result = await new SessionArchiveService(port, SETTINGS).runPass();

    should(result).deepEqual({ archived: 2, deferred: 0, live: 3 });
    should(calls.archived).deepEqual([['old', 'mid']]);
  });

  it('should hand the archive the roster the decision was made from, so the commit can check it again', async () => {
    const sessions = [finished('old', 72), finished('fresh', 2)];
    const { port, calls } = ports(sessions);

    await new SessionArchiveService(port, SETTINGS).runPass();

    should(calls.rosters).deepEqual([sessions]);
  });

  it('should ask about keep signals only for the sessions that already qualify', async () => {
    const { port, calls } = ports([
      finished('old', 72),
      finished('fresh', 2),
      finished('person', 72, { mode: 'interactive' }),
    ]);

    await new SessionArchiveService(port, SETTINGS).runPass();

    should(calls.asked).deepEqual([['old']]);
  });

  it('should not archive a session a signal keeps', async () => {
    const { port, calls } = ports([finished('a', 72), finished('b', 72)], new Map([['a', 'pinned']]));

    const result = await new SessionArchiveService(port, SETTINGS).runPass();

    should(calls.archived).deepEqual([['b']]);
    should(result?.archived).equal(1);
  });

  it('should do nothing, and ask nothing, when nothing qualifies', async () => {
    const { port, calls } = ports([finished('fresh', 1)]);

    const result = await new SessionArchiveService(port, SETTINGS).runPass();

    should(result).deepEqual({ archived: 0, deferred: 0, live: 1 });
    should(calls.asked).deepEqual([]);
    should(calls.archived).deepEqual([]);
  });

  it('should bound a pass and report what waits for the next', async () => {
    const sessions = Array.from({ length: 5 }, (_, at) => finished(`s${String(at)}`, 100 + at));
    const { port, calls } = ports(sessions);

    const result = await new SessionArchiveService(port, { afterMs: 24 * HOUR, passLimit: 2 }).runPass();

    should(result).deepEqual({ archived: 2, deferred: 3, live: 5 });
    should(calls.archived[0]).have.length(2);
  });

  it('should count only the sessions the archive actually let go', async () => {
    const { port } = ports([finished('a', 72), finished('b', 72)]);
    const reluctant: SessionArchivePorts = { ...port, archive: async () => 1 };

    should((await new SessionArchiveService(reluctant, SETTINGS).runPass())?.archived).equal(1);
  });

  it('should make a pass requested while one runs a no-op', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const { port } = ports([finished('a', 72)]);
    const slow: SessionArchivePorts = {
      ...port,
      sessions: async () => {
        await gate;
        return only([finished('a', 72)]);
      },
    };
    const service = new SessionArchiveService(slow, SETTINGS);

    const first = service.runPass();
    const second = await service.runPass();
    release();

    should(second).be.undefined();
    should((await first)?.archived).equal(1);
    should(await service.runPass()).not.be.undefined();
  });

  it('should let a failed pass be followed by another', async () => {
    const { port } = ports([finished('a', 72)]);
    let fail = true;
    const flaky: SessionArchivePorts = {
      ...port,
      sessions: async () => {
        if (fail) throw new Error('unreadable');
        return only([finished('a', 72)]);
      },
    };
    const service = new SessionArchiveService(flaky, SETTINGS);

    await should(service.runPass()).be.rejectedWith('unreadable');
    fail = false;
    should((await service.runPass())?.archived).equal(1);
  });

  it('should walk the due order page by page, from where the last page ended', async () => {
    const asked: (ArchiveCursor | undefined)[] = [];
    const pages: ArchivePage[] = [
      { roster: [finished('a', 100)], next: { endedAtMs: 1, id: 'a' } },
      { roster: [finished('b', 90)], next: { endedAtMs: 2, id: 'b' } },
      { roster: [finished('c', 80)], next: undefined },
    ];
    const { port } = ports([]);
    const walking: SessionArchivePorts = {
      ...port,
      sessions: async after => {
        asked.push(after);
        return pages[asked.length - 1] as ArchivePage;
      },
    };

    const result = await new SessionArchiveService(walking, SETTINGS).runPass();

    should(asked).deepEqual([undefined, { endedAtMs: 1, id: 'a' }, { endedAtMs: 2, id: 'b' }]);
    should(result?.archived).equal(3);
  });

  it('should not let kept ferrets at the front starve the ones behind them, and should keep its place between passes', async () => {
    const asked: (ArchiveCursor | undefined)[] = [];
    const order = Array.from({ length: ARCHIVE_PASS_PAGES + 2 }, (_, at) => `s${String(at)}`);
    const { port } = ports([], new Map(order.slice(0, ARCHIVE_PASS_PAGES).map(id => [id, 'pinned'])));
    const walking: SessionArchivePorts = {
      ...port,
      sessions: async after => {
        asked.push(after);
        const at = after === undefined ? 0 : order.indexOf(after.id) + 1;
        const id = order[at] as string;
        return { roster: [finished(id, 100 - at)], next: at + 1 < order.length ? { endedAtMs: at, id } : undefined };
      },
    };
    const service = new SessionArchiveService(walking, SETTINGS);

    const first = await service.runPass();
    // Every page of the first pass was a pinned ferret: nothing left, and the pass ended at its page bound, not a walk.
    should(first?.archived).equal(0);
    should(asked).have.length(ARCHIVE_PASS_PAGES);

    const second = await service.runPass();
    // The next pass starts where the last one stopped, and reaches the free ferrets.
    should(second?.archived).equal(2);
    should(asked[ARCHIVE_PASS_PAGES]).deepEqual({
      endedAtMs: ARCHIVE_PASS_PAGES - 1,
      id: order[ARCHIVE_PASS_PAGES - 1],
    });
  });
});
