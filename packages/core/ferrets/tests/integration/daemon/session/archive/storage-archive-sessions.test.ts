import { describe, it } from 'bun:test';
import should from 'should';
import { StorageArchiveSessions } from '../../../../../daemon/adapters/session/archive/storage-archive-sessions.ts';
import type { SessionId } from '../../../../../daemon/lib/session-id.ts';
import { lineageOf } from '../../../../support/daemon/session-archive-commit-contract.ts';

const NOW = Date.parse('2026-11-06T12:00:00.000Z');
const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();

interface World {
  config: Record<string, unknown>;
  state: Record<string, unknown>;
}

type Worlds = Record<string, World>;

/** The worlds as the lineage fixture reads documents: a live Map view, so a test's later edit is seen at once. */
const viewOf = (world: Worlds) => ({ keys: () => Object.keys(world), get: (key: string) => world[key] }) as never;

function storage(world: Worlds, beforeLocks: () => void = () => undefined) {
  const archived: string[][] = [];
  const names: (string | undefined)[] = [];
  const retained: string[] = [];
  const configReads: string[] = [];
  return {
    archived,
    names,
    retained,
    configReads,
    port: {
      retainSession: async (session: SessionId) => void retained.push(session),
      readConfig: async (session: SessionId) => {
        configReads.push(session);
        const entry = world[session];
        if (entry === undefined) throw new Error('torn');
        return entry.config as never;
      },
      archiveSessions: async (
        ids: readonly SessionId[],
        verify: (id: SessionId) => Promise<{ readonly name?: string } | undefined>,
      ) => {
        beforeLocks();
        const left: SessionId[] = [];
        for (const session of ids) {
          const verdict = await verify(session);
          if (verdict !== undefined) {
            left.push(session);
            names.push(verdict.name);
          }
        }
        archived.push(left);
        return left;
      },
    },
  };
}

const finished = (hours: number, config: Record<string, unknown> = {}): World => ({
  config: { mode: 'auto', ...config },
  state: { status: 'completed', finishedAt: ago(hours) },
});

function adapter(
  world: Worlds,
  options: { beforeLocks?: () => void; keeps?: ReadonlyMap<string, string>; asked?: string[][] } = {},
) {
  const { port, archived, names, retained, configReads } = storage(world, options.beforeLocks);
  const gone: string[][] = [];
  const left = new Set<string>();
  const reads = new StorageArchiveSessions(
    port,
    lineageOf(viewOf(world), each => left.has(each)),
    { nowMs: () => NOW },
    24 * HOUR,
    async ids => {
      options.asked?.push([...ids]);
      return options.keeps ?? new Map();
    },
    async ids => {
      gone.push([...ids]);
      for (const each of ids) left.add(each);
      return ids;
    },
  );
  return { reads, archived, names, retained, configReads, gone };
}

describe('the storage half of the session archive, over the lineage index', () => {
  it('should offer the due ferrets with the four facts the rule decides on, oldest end first', async () => {
    const { reads } = adapter({ 'new-1': finished(30), 'old-1': finished(48), 'recent-1': finished(2) });

    const page = await reads.sessions(undefined, 10);

    should(page.roster).deepEqual([
      { id: 'old-1', mode: 'auto', status: 'stopped', finishedAt: ago(48), parent: undefined },
      { id: 'new-1', mode: 'auto', status: 'stopped', finishedAt: ago(30), parent: undefined },
    ]);
    should(page.next).be.undefined();
  });

  it('should add the live descendants of a due lead, because the rule keeps a lead whose helper is live', async () => {
    const { reads } = adapter({
      'lead-1': finished(72),
      'kid-1': { config: { mode: 'auto', parent: 'lead-1' }, state: { status: 'running' } },
    });

    const { roster } = await reads.sessions(undefined, 10);

    should(roster.map(session => [session.id, session.status])).deepEqual([
      ['lead-1', 'stopped'],
      ['kid-1', 'working'],
    ]);
  });

  it('should page by the keyset and say where the next page starts', async () => {
    const { reads } = adapter({ 'a-1': finished(90), 'b-1': finished(80), 'c-1': finished(70) });

    const first = await reads.sessions(undefined, 2);
    should(first.roster.map(session => session.id)).deepEqual(['a-1', 'b-1']);
    should(first.next).deepEqual({ endedAtMs: NOW - 80 * HOUR, id: 'b-1' });

    const second = await reads.sessions(first.next, 2);
    should(second.roster.map(session => session.id)).deepEqual(['c-1']);
    should(second.next).be.undefined();
  });

  it('should never read a ferret’s documents to decide which are due', async () => {
    const { reads, configReads } = adapter({ 'a-1': finished(90), 'b-1': finished(80) });

    await reads.sessions(undefined, 10);

    should(configReads).deepEqual([]);
  });

  it('should archive only the sessions that still qualify when the lane is held, and say how many left', async () => {
    const world: Worlds = {
      'old-1': finished(48, { teammate: 'mika' }),
      'revived-1': finished(48),
      'taken-1': finished(48),
    };
    const { reads, archived, names, gone } = adapter(world, {
      beforeLocks: () => {
        // Revived between the decision and the archive: running again. Handed to a person since.
        world['revived-1'] = { config: { mode: 'auto' }, state: { status: 'running' } };
        world['taken-1'] = { config: { mode: 'interactive' }, state: { status: 'completed', finishedAt: ago(48) } };
      },
    });

    const left = await reads.archive(['old-1', 'revived-1', 'taken-1'], (await reads.sessions(undefined, 10)).roster);

    should(left).equal(1);
    should(archived).deepEqual([['old-1']]);
    // The name it answered to goes into the registry, so a callsign still addresses it.
    should(names).deepEqual(['mika']);
    should(gone).deepEqual([['old-1']]);
  });

  describe('at the commit boundary', () => {
    const family = (): Worlds => ({
      'lead-1': finished(72),
      'kid-1': finished(48, { parent: 'lead-1' }),
    });

    it('should archive a lead together with the children that leave before it', async () => {
      const { reads, archived } = adapter(family());

      const left = await reads.archive(['kid-1', 'lead-1'], (await reads.sessions(undefined, 10)).roster);

      should(left).equal(2);
      should(archived).deepEqual([['kid-1', 'lead-1']]);
    });

    it('should keep the lead live when its child revived after the decision and before the locks were taken', async () => {
      const world = family();
      const { reads, archived } = adapter(world, {
        beforeLocks: () => {
          world['kid-1'] = { config: { mode: 'auto', parent: 'lead-1' }, state: { status: 'running' } };
        },
      });
      const roster = (await reads.sessions(undefined, 10)).roster;

      const left = await reads.archive(['kid-1', 'lead-1'], roster);

      should(left).equal(0);
      should(archived).deepEqual([[]]);
    });

    it('should keep the lead live when a child appeared after the roster was read', async () => {
      const world = family();
      delete world['kid-1'];
      const { reads, archived } = adapter(world, {
        beforeLocks: () => {
          world['late-1'] = { config: { mode: 'auto', parent: 'lead-1' }, state: { status: 'running' } };
        },
      });
      const roster = (await reads.sessions(undefined, 10)).roster;

      const left = await reads.archive(['lead-1'], roster);

      should(left).equal(0);
      should(archived).deepEqual([[]]);
    });

    it('should keep the lead live when a child cannot be told to leave', async () => {
      const { reads } = adapter(family());

      // Only the lead was named: its child is live and not leaving.
      should(await reads.archive(['lead-1'], (await reads.sessions(undefined, 10)).roster)).equal(0);
    });

    it('should ask the keep signals again for the sessions being archived, and keep one that gained a signal', async () => {
      const asked: string[][] = [];
      const { reads, archived, retained, gone } = adapter(
        { 'a-1': finished(48), 'b-1': finished(48) },
        { keeps: new Map([['b-1', 'pinned']]), asked },
      );

      const left = await reads.archive(['a-1', 'b-1'], (await reads.sessions(undefined, 10)).roster);

      should(left).equal(1);
      should(archived).deepEqual([['a-1']]);
      // One question for the whole group, followed by the post-commit check of those that left.
      should(asked).deepEqual([['a-1', 'b-1'], ['a-1']]);
      should(retained).deepEqual([]);
      should(gone).deepEqual([['a-1']]);
    });

    it('should bring back a ferret that gained a keep signal while the registry was being written, and never announce it', async () => {
      const asked: string[][] = [];
      let call = 0;
      const world: Worlds = { 'a-1': finished(48) };
      const { port, retained } = storage(world);
      const gone: string[][] = [];
      const reads = new StorageArchiveSessions(
        port,
        lineageOf(viewOf(world), () => false),
        { nowMs: () => NOW },
        24 * HOUR,
        async ids => {
          asked.push([...ids]);
          call += 1;
          // Quiet at the boundary, a pin by the time the registry has been written.
          return call === 1 ? new Map() : new Map(ids.map(each => [each, 'pinned'] as const));
        },
        async ids => (gone.push([...ids]), ids),
      );

      const left = await reads.archive(['a-1'], (await reads.sessions(undefined, 10)).roster);

      should(left).equal(0);
      should(retained).deepEqual(['a-1']);
      should(gone).deepEqual([]);
    });

    it('should keep a lead live when its child gained a keep signal', async () => {
      const { reads } = adapter(family(), { keeps: new Map([['kid-1', 'open agenda item']]) });

      should(await reads.archive(['kid-1', 'lead-1'], (await reads.sessions(undefined, 10)).roster)).equal(0);
    });
  });
});
