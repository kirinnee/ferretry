import { describe, expect, it } from 'bun:test';
import { boardErr, boardOk } from '../../../contract/index.ts';
import { NO_BOARD_FILTERS, toServerQuery } from '../../../app/lib/board-model.ts';
import { laneKeyOf } from '../../../app/lib/board-model.ts';
import { BOARD_DERIVE_MS, DaemonBoardStore } from '../../../app/lib/board-store.ts';
import type { DaemonId } from '../../../app/lib/machine.ts';
import {
  boardTask,
  deferred,
  fakeDaemon,
  fakeEnvironment,
  fakePort,
  flush,
  laneSetFor,
  laptop,
  OTHER_PROJECT,
  PROJECT,
  workstation,
} from './board-support.ts';

const query = toServerQuery(NO_BOARD_FILTERS);
const lanes = laneSetFor();
const event = (taskIds: string[]) => ({ projectId: PROJECT, taskIds });

const open = (port = fakePort(), environment = fakeEnvironment()) => {
  const store = new DaemonBoardStore(port, environment);
  return { store, port, environment };
};

const tasksOf = (store: DaemonBoardStore, key: string, daemonId: DaemonId) =>
  [...(store.view(key)?.slices.get(daemonId)?.cards.values() ?? [])].map(entry => `${entry.id}:${entry.laneId}`);

const pagesOf = (port: ReturnType<typeof fakePort>) => port.calls.filter(call => call.startsWith('find:'));

describe('DaemonBoardStore reads', () => {
  it('reads every machine and keeps a same-numbered card on each, apart', async () => {
    const daemon = fakeDaemon();
    daemon.on(laptop).set(boardTask('F12', { title: laptop.daemonId }));
    daemon.on(workstation).set(boardTask('F12', { title: workstation.daemonId }));
    const { store } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop, workstation]);
    await flush();
    expect(store.view(key)?.slices.get(laptop.daemonId)?.cards.get('F12')?.title).toBe(laptop.daemonId);
    expect(store.view(key)?.slices.get(workstation.daemonId)?.cards.get('F12')?.title).toBe(workstation.daemonId);
    expect(store.view(key)?.slices.get(laptop.daemonId)?.status).toBe('ready');
    expect(store.view(key)?.slices.get(laptop.daemonId)?.version).toBe('4.110.0');
    expect(store.view(key)?.slices.get(laptop.daemonId)?.laneSets.get(PROJECT)).toEqual(lanes);
  });

  it('shares one view between pages asking the same thing and drops it when the last lets go', async () => {
    const daemon = fakeDaemon([boardTask('F1')]);
    const { store, port } = open(fakePort({ ...daemon.port }));
    const first = store.watch(query, [laptop]);
    const second = store.watch(query, [laptop]);
    await flush();
    expect(first.key).toBe(second.key);
    expect(pagesOf(port)).toHaveLength(1);
    first.release();
    expect(store.view(first.key)).not.toBeNull();
    second.release();
    second.release();
    expect(store.view(first.key)).toBeNull();
  });

  it('reads one page of each lane that holds tasks, and none of the lanes the counts say are empty', async () => {
    const daemon = fakeDaemon([
      boardTask('F1', { laneId: 'implement' }),
      boardTask('F2', { laneId: 'review' }),
      boardTask('F3', { laneId: 'closed' }),
    ]);
    const { store, port } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop]);
    await flush();
    // The open board: backlog…verify lanes with tasks in them; Closed is not on it, and Todo / Plan hold nothing.
    expect(
      pagesOf(port)
        .map(call => call.split(':')[2])
        .sort(),
    ).toEqual(['implement/public', 'review/public']);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:review']);
    expect(store.view(key)?.slices.get(laptop.daemonId)?.laneCounts.get(PROJECT)?.get('implement')).toBe(1);
  });

  it('reads the private page of each lane too when Show private is on', async () => {
    const daemon = fakeDaemon([boardTask('F1'), boardTask('F2', { askedBy: 'agent' })]);
    const { store, port } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch({ ...query, agents: true }, [laptop]);
    await flush();
    // Private tasks are not counted, so each shown lane has a private page; the public pages are the ones that hold tasks.
    const asked = pagesOf(port).map(call => call.split(':')[2]);
    expect(asked).toContain('implement/private');
    expect(asked).toContain('implement/public');
    expect(asked.filter(page => page?.endsWith('/public'))).toEqual(['implement/public']);
    expect(tasksOf(store, key, laptop.daemonId).sort()).toEqual(['F1:implement', 'F2:implement']);
  });

  it('reads the lane under a phone’s strip, and the children of a task, as asked', async () => {
    const daemon = fakeDaemon([
      boardTask('F1', { laneId: 'implement' }),
      boardTask('F2', { laneId: 'review' }),
      boardTask('F3', { parent: { id: 'F1' } }),
    ]);
    const { store, port } = open(fakePort({ ...daemon.port }));
    store.watch({ ...query, laneIds: ['review'] }, [laptop]);
    await flush();
    expect(pagesOf(port).map(call => call.split(':')[2])).toEqual(['review/public']);
    const family = fakeDaemon([boardTask('F1'), boardTask('F3', { parent: { id: 'F1' } })]);
    const scoped = open(fakePort({ ...family.port }));
    const { key } = scoped.store.watch({ ...query, state: 'all', agents: true, parent: 'F1' }, [laptop]);
    await flush();
    expect(pagesOf(scoped.port).map(call => call.split(':')[2])).toEqual(['parent']);
    expect(tasksOf(scoped.store, key, laptop.daemonId)).toEqual(['F3:implement']);
  });

  it('reads a page at a time and shows more on request, never reading what was not asked for', async () => {
    const daemon = fakeDaemon(
      Array.from({ length: 5 }, (_, index) => boardTask(`F${index + 1}`)),
      { pageSize: 2 },
    );
    const { store, port } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop]);
    await flush();
    const slice = () => store.view(key)?.slices.get(laptop.daemonId);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
    expect(slice()?.truncated).toBe(true);
    expect(slice()?.moreLanes.has(laneKeyOf(PROJECT, 'implement'))).toBe(true);
    await store.loadMore(key, laptop.daemonId, PROJECT, 'implement');
    expect(tasksOf(store, key, laptop.daemonId)).toEqual([
      'F1:implement',
      'F2:implement',
      'F3:implement',
      'F4:implement',
    ]);
    await store.loadMoreAll(key, laptop.daemonId);
    expect(tasksOf(store, key, laptop.daemonId)).toHaveLength(5);
    expect(slice()?.truncated).toBe(false);
    expect(pagesOf(port).map(call => call.split(':')[3])).toEqual(['', 'o2', 'o4']);
  });

  it('says a machine failed without blanking the cards it already had', async () => {
    const daemon = fakeDaemon([boardTask('F1')]);
    let fail = false;
    const port = fakePort({
      ...daemon.port,
      find: async (...asked) => {
        if (fail) throw new Error('daemon down');
        return await (daemon.port.find as NonNullable<typeof daemon.port.find>)(...asked);
      },
    });
    const { store, environment } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    fail = true;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    const slice = store.view(key)?.slices.get(laptop.daemonId);
    expect(slice?.status).toBe('error');
    expect(slice?.error).toBe('daemon down');
    expect(slice?.cards.has('F1')).toBe(true);
  });

  it('is an error, not an empty board, when the machine cannot say its projects', async () => {
    const port = fakePort({
      projects: async () => {
        throw new Error('no projects');
      },
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    expect(store.view(key)?.slices.get(laptop.daemonId)?.status).toBe('error');
  });

  it('paints what the device holds before the daemon answers, and the answer replaces it', async () => {
    const daemon = fakeDaemon([boardTask('F1', { title: 'fresh' })]);
    const answered = deferred<void>();
    const port = fakePort({
      ...daemon.port,
      peekFind: async (_daemon, _query, unit) =>
        unit.kind === 'lane' && unit.lane === 'implement'
          ? { v: 1, tasks: [boardTask('F1', { title: 'held' })], next: null, version: 1, category: null, laneSet: null }
          : undefined,
      counts: async () => {
        await answered.promise;
        return {
          counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 0 },
          lanes: {},
          version: 1,
          quarantined: [],
        };
      },
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    expect(store.view(key)?.slices.get(laptop.daemonId)?.cards.get('F1')?.title).toBe('held');
    expect(store.view(key)?.slices.get(laptop.daemonId)?.status).toBe('loading');
    answered.resolve();
    await flush();
    expect(store.view(key)?.slices.get(laptop.daemonId)?.cards.get('F1')?.title).toBe('fresh');
    expect(store.view(key)?.slices.get(laptop.daemonId)?.status).toBe('ready');
  });

  it('takes out of the view a task a re-read no longer finds, and keeps one it did not read', async () => {
    const daemon = fakeDaemon([boardTask('F1'), boardTask('F2')]);
    const { store, environment } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop]);
    await flush();
    daemon.on(laptop).remove('F2');
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement']);
  });
});

describe('DaemonBoardStore a ferret’s focus task', () => {
  const crowded = (count: number) =>
    fakeDaemon(
      Array.from({ length: count }, (_, index) => boardTask(`F${index + 1}`, { owner: 'ferret-x' })),
      { pageSize: 2 },
    );
  const asking = { ...query, state: 'all' as const, agents: true, ferrets: ['ferret-x'] };

  it('shows the focus task even when it is past every page the view reads', async () => {
    const daemon = crowded(30);
    const { store, port } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch({ ...asking, focus: 'F30' }, [laptop]);
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toContain('F30:implement');
    expect(port.calls.filter(call => call === `card:${laptop.daemonId}:F30`)).toHaveLength(1);
    // Without a focus the same view reads only its pages (4 pages of 2).
    const plain = open(fakePort({ ...daemon.port }));
    const view = plain.store.watch({ ...asking, focus: null }, [laptop]);
    await flush();
    expect(tasksOf(plain.store, view.key, laptop.daemonId)).toHaveLength(8);
    expect(tasksOf(plain.store, view.key, laptop.daemonId)).not.toContain('F30:implement');
  });

  it('shows no focus task the machine does not have, and still shows its pages', async () => {
    const daemon = crowded(3);
    const { store } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch({ ...asking, focus: 'F99' }, [laptop]);
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement', 'F3:implement']);
  });

  it('keeps the pages when the read of the focus task fails', async () => {
    const daemon = crowded(3);
    const { store } = open(
      fakePort({
        ...daemon.port,
        card: async () => {
          throw new Error('offline');
        },
      }),
    );
    const { key } = store.watch({ ...asking, focus: 'F3' }, [laptop]);
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement', 'F3:implement']);
  });
});

describe('DaemonBoardStore live updates', () => {
  const live = async (initial = [boardTask('F1'), boardTask('F2')]) => {
    const daemon = fakeDaemon(initial);
    const port = fakePort({ ...daemon.port });
    const harness = open(port);
    const { key } = harness.store.watch(query, [laptop]);
    await flush();
    return { ...harness, daemon, served: daemon.on(laptop), key };
  };

  it('asks once what changed since it last looked, not for the cards a board.changed names or for the board', async () => {
    const { store, port, served, key } = await live();
    const pages = pagesOf(port).length;
    served.set(boardTask('F2', { laneId: 'review' }));
    store.noteEvent(laptop.daemonId, event(['F2', 'F2']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:review']);
    expect(port.calls.filter(call => call.startsWith('changes:'))).toEqual([`changes:${laptop.daemonId}:2`]);
    expect(port.calls.filter(call => call.startsWith('card:'))).toEqual([]);
    expect(pagesOf(port)).toHaveLength(pages);
  });

  it('reads a board.changed from a daemon one build behind, which still says cardIds', async () => {
    const { store, served, key } = await live();
    served.set(boardTask('F2', { laneId: 'review' }));
    store.noteEvent(laptop.daemonId, { projectId: PROJECT, cardIds: ['F2'] });
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:review']);
  });

  it('adds a new task, and takes out one the machine no longer has', async () => {
    const { store, served, key } = await live();
    served.set(boardTask('F3'));
    served.remove('F1');
    store.noteEvent(laptop.daemonId, event(['F3', 'F1']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId).sort()).toEqual(['F2:implement', 'F3:implement']);
  });

  it('takes a task out of a board it no longer belongs to (closed, on the open board)', async () => {
    const { store, served, key } = await live();
    served.set(boardTask('F1', { laneId: 'closed' }));
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F2:implement']);
  });

  it('asks again from where it got to, so a second event reads only what is newer', async () => {
    const { store, port, served } = await live();
    served.set(boardTask('F1', { title: 'one' }));
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    served.set(boardTask('F2', { title: 'two' }));
    store.noteEvent(laptop.daemonId, event(['F2']));
    await flush();
    expect(port.calls.filter(call => call.startsWith('changes:'))).toEqual([
      `changes:${laptop.daemonId}:2`,
      `changes:${laptop.daemonId}:3`,
    ]);
  });

  it('asks one question at a time and once more for the events that came meanwhile', async () => {
    const { store, port, served } = await live();
    const held = deferred<void>();
    const changes = port.changes;
    let first = true;
    port.changes = async (...asked) => {
      if (first) {
        first = false;
        await held.promise;
      }
      return await changes(...asked);
    };
    served.set(boardTask('F1', { title: 'one' }));
    store.noteEvent(laptop.daemonId, event(['F1']));
    store.noteEvent(laptop.daemonId, event(['F1']));
    store.noteEvent(laptop.daemonId, event(['F1']));
    held.resolve();
    await flush();
    expect(port.calls.filter(call => call.startsWith('changes:'))).toHaveLength(2);
  });

  it('reads the pages again when the daemon says its feed cannot serve the cursor', async () => {
    const { store, port, served, key } = await live();
    const pages = pagesOf(port).length;
    served.set(boardTask('F2', { laneId: 'review' }));
    port.changes = async () => ({ v: 1, tasks: [], gone: [], reset: true, version: 99 });
    store.noteEvent(laptop.daemonId, event(['F2']));
    await flush();
    expect(pagesOf(port).length).toBeGreaterThan(pages);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:review']);
  });

  it('tracks a task a delta adds under its lane, so a re-read of the pages can take it out again', async () => {
    const { store, port, served, key } = await live();
    // The review lane held nothing when the counts were read, so it was never asked for.
    expect(pagesOf(port).map(call => call.split(':')[2])).not.toContain('review/public');
    served.set(boardTask('F3', { laneId: 'review' }));
    store.noteEvent(laptop.daemonId, event(['F3']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toContain('F3:review');
    // It leaves the board inside a burst the feed cannot serve: the pages are read again, and it is not on them.
    served.remove('F3');
    port.changes = async () => ({ v: 1, tasks: [], gone: [], reset: true, version: 99 });
    store.noteEvent(laptop.daemonId, event(['F3']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
  });

  it('takes a task a delta added out when the beat re-reads the pages and no longer finds it', async () => {
    const { store, served, key, environment } = await live();
    served.set(boardTask('F3', { laneId: 'implement' }));
    store.noteEvent(laptop.daemonId, event(['F3']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toContain('F3:implement');
    served.remove('F3');
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
  });

  it('forgets a task in its lane when a later delta takes it out, and a re-read does not bring it back', async () => {
    const { store, served, key, environment } = await live();
    served.set(boardTask('F3', { laneId: 'implement' }));
    store.noteEvent(laptop.daemonId, event(['F3']));
    await flush();
    served.set(boardTask('F3', { laneId: 'closed' }));
    store.noteEvent(laptop.daemonId, event(['F3']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
  });

  it('holds a delta’s task under the children or ferrets scope and the private page of its lane, and drops it from each', async () => {
    const family = fakeDaemon([boardTask('F1'), boardTask('F3', { parent: { id: 'F1' }, owner: 'ferret-x' })]);
    const scoped = open(fakePort({ ...family.port }));
    const children = scoped.store.watch({ ...query, state: 'all', agents: true, parent: 'F1' }, [laptop]);
    const held = scoped.store.watch({ ...query, state: 'all', agents: true, ferrets: ['ferret-x'] }, [laptop]);
    const lanes = scoped.store.watch({ ...query, agents: true }, [laptop]);
    await flush();
    const served = family.on(laptop);
    served.set(boardTask('F4', { parent: { id: 'F1' }, owner: 'ferret-x', askedBy: 'agent' }));
    scoped.store.noteEvent(laptop.daemonId, event(['F4']));
    await flush();
    for (const { key } of [children, held, lanes])
      expect(tasksOf(scoped.store, key, laptop.daemonId)).toContain('F4:implement');
    served.remove('F4');
    scoped.environment.advance(BOARD_DERIVE_MS);
    scoped.environment.fire();
    await flush();
    for (const { key } of [children, held, lanes])
      expect(tasksOf(scoped.store, key, laptop.daemonId)).not.toContain('F4:implement');
  });

  it('ignores other events, malformed ones, and machines nothing is watching', async () => {
    const { store, port } = await live();
    const before = port.calls.length;
    store.noteEvent(laptop.daemonId, { type: 'session.started', data: {} });
    store.noteEvent(laptop.daemonId, { projectId: PROJECT, cardIds: 'F1' });
    store.noteEvent(workstation.daemonId, event(['F1']));
    await flush();
    expect(port.calls).toHaveLength(before);
  });

  it('leaves the board alone when the question fails', async () => {
    const { store, port, key } = await live();
    port.changes = async () => {
      throw new Error('boom');
    };
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement', 'F2:implement']);
  });

  it('does not let a page read issued before an event overwrite the newer task', async () => {
    const daemon = fakeDaemon([boardTask('F1')]);
    const held = deferred<void>();
    let slow = false;
    const port = fakePort({
      ...daemon.port,
      find: async (...asked) => {
        const page = await (daemon.port.find as NonNullable<typeof daemon.port.find>)(...asked);
        if (slow) await held.promise;
        return page;
      },
    });
    const { store, environment } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    slow = true;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    // The beat's read has the task where it was; the event's answer says it moved, and is newer.
    daemon.on(laptop).set(boardTask('F1', { laneId: 'review' }));
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:review']);
    held.resolve();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:review']);
  });

  it('does not let an older page read bring back a task an event removed', async () => {
    const daemon = fakeDaemon([boardTask('F1')]);
    const held = deferred<void>();
    let slow = false;
    const port = fakePort({
      ...daemon.port,
      find: async (...asked) => {
        const page = await (daemon.port.find as NonNullable<typeof daemon.port.find>)(...asked);
        if (slow) await held.promise;
        return page;
      },
    });
    const { store, environment } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    slow = true;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    daemon.on(laptop).remove('F1');
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual([]);
    held.resolve();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual([]);
  });

  it('lets a page read issued after an event win, including a removal', async () => {
    const { store, served, key, environment } = await live();
    served.remove('F2');
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement']);
  });
});

describe('DaemonBoardStore cadence', () => {
  it('re-reads the open pages every thirty seconds while a page is open, and stops when it closes', async () => {
    const { store, port, environment } = open(fakePort({ ...fakeDaemon([boardTask('F1')]).port }));
    const watching = store.watch(query, [laptop]);
    await flush();
    const reads = () => pagesOf(port).length;
    expect(reads()).toBe(1);
    environment.fire();
    await flush();
    expect(reads()).toBe(1);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(reads()).toBe(2);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(reads()).toBe(3);
    watching.release();
    expect(environment.pending()).toBe(0);
  });

  it('re-reads as many pages of a lane as the person has opened', async () => {
    const daemon = fakeDaemon(
      Array.from({ length: 5 }, (_, index) => boardTask(`F${index + 1}`)),
      { pageSize: 2 },
    );
    const { store, port, environment } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop]);
    await flush();
    await store.loadMore(key, laptop.daemonId, PROJECT, 'implement');
    const before = pagesOf(port).length;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(pagesOf(port).length - before).toBe(2);
    expect(tasksOf(store, key, laptop.daemonId)).toHaveLength(4);
  });

  it('holds a view asked for without a beat by events alone, and a beat from any watcher keeps it', async () => {
    const { store, port, environment } = open(fakePort({ ...fakeDaemon([boardTask('F1')]).port }));
    const quiet = store.watch(query, [laptop], { beat: false });
    await flush();
    expect(environment.pending()).toBe(0);
    const beating = store.watch(query, [laptop]);
    expect(environment.pending()).toBe(1);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(pagesOf(port)).toHaveLength(2);
    beating.release();
    quiet.release();
    expect(environment.pending()).toBe(0);
  });

  it('stops the beat when the last beating watcher lets go, though a quiet one stays', async () => {
    const { store, port, environment } = open(fakePort({ ...fakeDaemon([boardTask('F1')]).port }));
    const quiet = store.watch(query, [laptop], { beat: false });
    const beating = store.watch(query, [laptop]);
    await flush();
    expect(environment.pending()).toBe(1);
    beating.release();
    expect(environment.pending()).toBe(0);
    const reads = pagesOf(port).length;
    environment.advance(BOARD_DERIVE_MS * 3);
    environment.fire();
    await flush();
    expect(pagesOf(port)).toHaveLength(reads);
    quiet.release();
  });

  it('reads nothing while the page is hidden and the next beat after it is shown', async () => {
    const { store, port, environment } = open(fakePort({ ...fakeDaemon([boardTask('F1')]).port }));
    store.watch(query, [laptop]);
    await flush();
    environment.show(false);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(pagesOf(port)).toHaveLength(1);
    environment.show(true);
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(pagesOf(port)).toHaveLength(2);
  });

  it('refreshes one machine on demand', async () => {
    const { store, port } = open(fakePort({ ...fakeDaemon([boardTask('F1')]).port }));
    const { key } = store.watch(query, [laptop, workstation]);
    await flush();
    await store.refresh(key, laptop.daemonId);
    await store.refresh('missing', laptop.daemonId);
    expect(pagesOf(port).filter(call => call.startsWith(`find:${laptop.daemonId}:`))).toHaveLength(2);
    expect(pagesOf(port).filter(call => call.startsWith(`find:${workstation.daemonId}:`))).toHaveLength(1);
  });
});

describe('DaemonBoardStore forgetting a machine', () => {
  it('drops its slices and ignores what it was still being asked', async () => {
    const daemon = fakeDaemon();
    daemon.on(laptop).set(boardTask('F1'));
    daemon.on(workstation).set(boardTask('F2'));
    const held = deferred<void>();
    const port = fakePort({
      ...daemon.port,
      find: async (machine, ...asked) => {
        const page = await (daemon.port.find as NonNullable<typeof daemon.port.find>)(machine, ...asked);
        if (machine.daemonId === laptop.daemonId) await held.promise;
        return page;
      },
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop, workstation]);
    await flush();
    store.clearDaemon(laptop.daemonId);
    held.resolve();
    await flush();
    expect(store.view(key)?.slices.has(laptop.daemonId)).toBe(false);
    expect(tasksOf(store, key, workstation.daemonId)).toEqual(['F2:implement']);
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(store.view(key)?.slices.has(laptop.daemonId)).toBe(false);
  });
});

describe('DaemonBoardStore writes', () => {
  it('puts the card the daemon answers into every view and page showing it', async () => {
    const moved = boardTask('F1', { laneId: 'review' });
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      card: async () => ({ card: boardTask('F1'), laneSet: lanes }),
      act: async () => boardOk({ card: moved, laneSet: lanes }),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    const releaseTask = store.watchTask(laptop, 'F1');
    await flush();
    const answer = await store.act(laptop, 'F1', { action: 'move', to: 'review' });
    expect(answer.ok).toBe(true);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:review']);
    expect(store.taskState(laptop.daemonId, 'F1').task?.laneId).toBe('review');
    releaseTask();
  });

  it('takes a task out of a view the daemon says it no longer belongs to (moved to Closed on the open board)', async () => {
    const closed = boardTask('F1', { laneId: 'closed' });
    const daemon = fakeDaemon([boardTask('F1'), boardTask('F2')]);
    const port = fakePort({
      ...daemon.port,
      act: async () => boardOk({ card: closed, laneSet: lanes }),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    await store.act(laptop, 'F1', { action: 'move', to: 'closed' });
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F2:implement']);
  });

  it('changes nothing when the daemon refuses, and hands the refusal back', async () => {
    const refusal = { status: 409, message: 'needs a reason', boardCode: 'reason-required' as const };
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      act: async () => boardErr(refusal),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    const answer = await store.act(laptop, 'F1', { action: 'move', to: 'plan', reason: 'x' });
    expect(answer).toEqual(boardErr(refusal));
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement']);
  });
});

describe('DaemonBoardStore create', () => {
  const request = { kind: 'feature', title: 'Try it', ask: { text: 'do it', source: 'owner (board)' } } as const;

  it('puts the card the daemon opened into the views showing that machine', async () => {
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      create: async () => boardOk({ card: boardTask('F9'), laneSet: lanes }),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    const answer = await store.create(laptop, request);
    expect(answer.ok && answer.value.id).toBe('F9');
    expect(tasksOf(store, key, laptop.daemonId).sort()).toEqual(['F1:implement', 'F9:implement']);
  });

  it('changes nothing when the daemon refuses, and hands the refusal back', async () => {
    const refusal = { status: 403, message: 'owner only', boardCode: 'owner-gate' as const };
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      create: async () => boardErr(refusal),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    expect(await store.create(laptop, request)).toEqual(boardErr(refusal));
    expect(tasksOf(store, key, laptop.daemonId)).toEqual(['F1:implement']);
  });

  it('does not place a card the machine was forgotten before it was opened', async () => {
    const opened = deferred<ReturnType<typeof boardOk>>();
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      create: async () => (await opened.promise) as never,
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    await flush();
    const pending = store.create(laptop, request);
    store.clearDaemon(laptop.daemonId);
    opened.resolve(boardOk({ card: boardTask('F9'), laneSet: lanes }));
    expect((await pending).ok).toBe(true);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual([]);
  });

  it('skips views that do not show the machine', async () => {
    const port = fakePort({
      ...fakeDaemon([boardTask('F1')]).port,
      create: async () => boardOk({ card: boardTask('F9'), laneSet: lanes }),
    });
    const { store } = open(port);
    const { key } = store.watch(query, [workstation]);
    await flush();
    await store.create(laptop, request);
    expect(tasksOf(store, key, laptop.daemonId)).toEqual([]);
  });
});

describe('DaemonBoardStore one card and projects', () => {
  it('reads one card, says when the machine has none, re-reads on its event and on the beat', async () => {
    let task: ReturnType<typeof boardTask> | null = boardTask('F1');
    const port = fakePort({ card: async () => (task === null ? null : { card: task, laneSet: lanes }) });
    const { store, environment } = open(port);
    const release = store.watchTask(laptop, 'F1');
    store.watchTask(laptop, 'F1')();
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1')).toMatchObject({ status: 'ready', missing: false });
    task = boardTask('F1', { laneId: 'review' });
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1').task?.laneId).toBe('review');
    task = null;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1')).toMatchObject({ missing: true, task: null });
    release();
    expect(environment.pending()).toBe(0);
    expect(store.taskState(laptop.daemonId, 'F1').status).toBe('idle');
  });

  it('keeps the task it holds when the event’s re-read fails', async () => {
    let fail = false;
    const port = fakePort({
      card: async () => {
        if (fail) throw new Error('down');
        return { card: boardTask('F1'), laneSet: lanes };
      },
    });
    const { store } = open(port);
    const release = store.watchTask(laptop, 'F1');
    await flush();
    fail = true;
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1')).toMatchObject({ status: 'ready', task: { id: 'F1' } });
    release();
  });

  it('holds a card watched without a beat by events alone, and a later beat from any watcher arms the timer', async () => {
    let task = boardTask('F1');
    const port = fakePort({ card: async () => ({ card: task, laneSet: lanes }) });
    const { store, environment } = open(port);
    const quiet = store.watchTask(laptop, 'F1', { beat: false });
    await flush();
    expect(environment.pending()).toBe(0);
    task = boardTask('F1', { laneId: 'review' });
    store.noteEvent(laptop.daemonId, event(['F1']));
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1').task?.laneId).toBe('review');
    expect(environment.pending()).toBe(0);
    const beating = store.watchTask(laptop, 'F1');
    expect(environment.pending()).toBe(1);
    beating();
    quiet();
    expect(environment.pending()).toBe(0);
  });

  it('stops the beat on a card when the last beating holder lets go, though a quiet inline holder stays', async () => {
    const port = fakePort({ card: async () => ({ card: boardTask('F1'), laneSet: lanes }) });
    const { store, environment } = open(port);
    const quiet = store.watchTask(laptop, 'F1', { beat: false });
    const first = store.watchTask(laptop, 'F1');
    const second = store.watchTask(laptop, 'F1');
    await flush();
    expect(environment.pending()).toBe(1);
    first();
    expect(environment.pending()).toBe(1);
    second();
    expect(environment.pending()).toBe(0);
    const reads = port.calls.filter(call => call.startsWith('card:')).length;
    environment.advance(BOARD_DERIVE_MS * 3);
    environment.fire();
    await flush();
    expect(port.calls.filter(call => call.startsWith('card:'))).toHaveLength(reads);
    expect(store.taskState(laptop.daemonId, 'F1').status).toBe('ready');
    quiet();
    expect(store.taskState(laptop.daemonId, 'F1').status).toBe('idle');
  });

  it('keeps the card it had when a re-read fails', async () => {
    let fail = false;
    const port = fakePort({
      card: async () => {
        if (fail) throw new Error('nope');
        return { card: boardTask('F1'), laneSet: lanes };
      },
    });
    const { store, environment } = open(port);
    store.watchTask(laptop, 'F1');
    await flush();
    fail = true;
    environment.advance(BOARD_DERIVE_MS);
    environment.fire();
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1')).toMatchObject({ status: 'error', error: 'nope' });
    expect(store.taskState(laptop.daemonId, 'F1').task?.id).toBe('F1');
  });

  it('reads each machine’s projects once and reads none from a machine with none', async () => {
    const port = fakePort({
      projects: async daemon => {
        port.calls.push(`projects:${daemon.daemonId}`);
        return daemon.daemonId === laptop.daemonId
          ? [{ id: PROJECT, name: 'ferretry', path: null, laneSet: lanes }]
          : [];
      },
    });
    const { store } = open(port);
    const releaseLaptop = store.watchProjects(laptop);
    store.watchProjects(workstation);
    store.watchProjects(laptop)();
    await flush();
    expect(store.projectsState(laptop.daemonId)).toMatchObject({ status: 'ready' });
    expect(store.projectsState(laptop.daemonId).projects?.[0]?.name).toBe('ferretry');
    expect(store.projectsState(workstation.daemonId)).toMatchObject({ status: 'ready', projects: [] });
    expect(port.calls.filter(call => call === `projects:${laptop.daemonId}`)).toHaveLength(1);
    releaseLaptop();
    releaseLaptop();
  });

  it('keeps projects it had and reports the error when a refresh fails, and forgets them with the machine', async () => {
    let fail = false;
    const port = fakePort({
      projects: async () => {
        if (fail) throw new Error('later');
        return [];
      },
    });
    const { store } = open(port);
    store.watchProjects(laptop);
    await flush();
    fail = true;
    await store.refreshProjects(laptop);
    expect(store.projectsState(laptop.daemonId)).toMatchObject({ status: 'error', error: 'later', projects: [] });
    store.clearDaemon(laptop.daemonId);
    expect(store.projectsState(laptop.daemonId).status).toBe('idle');
  });
});

describe('DaemonBoardStore lanes', () => {
  const changed = { ...lanes, version: 2, confirmedBy: null, proposedBy: 'ferret' };

  it('puts the set the daemon answers into the project list and every board showing the project', async () => {
    const port = fakePort({
      projects: async () => [
        { id: PROJECT, name: 'ferretry', path: null, laneSet: lanes },
        { id: OTHER_PROJECT, name: 'other', path: null, laneSet: null },
      ],
      lanes: async (_daemon, projectId, request) => {
        port.calls.push(`lanes:${projectId}:${request.action}`);
        return boardOk({ laneSet: changed, ask: 'not-needed' });
      },
    });
    const { store } = open(port);
    const { key } = store.watch(query, [laptop]);
    store.watchProjects(laptop);
    await flush();
    let heard = 0;
    store.subscribe(() => {
      heard += 1;
    });
    const answer = await store.changeLanes(laptop, PROJECT, { action: 'confirm', version: 1 });
    expect(answer.ok).toBe(true);
    expect(port.calls).toContain(`lanes:${PROJECT}:confirm`);
    expect(store.projectsState(laptop.daemonId).projects?.map(project => project.laneSet?.version ?? null)).toEqual([
      2,
      null,
    ]);
    expect(store.view(key)?.slices.get(laptop.daemonId)?.laneSets.get(PROJECT)?.version).toBe(2);
    expect(heard).toBeGreaterThan(0);
  });

  it('changes nothing when the daemon refuses, and hands the refusal back', async () => {
    const port = fakePort({
      projects: async () => [{ id: PROJECT, name: 'ferretry', path: null, laneSet: lanes }],
      lanes: async () => boardErr({ status: 409, message: 'moved on', code: 'version-conflict' }),
    });
    const { store } = open(port);
    store.watchProjects(laptop);
    await flush();
    const answer = await store.changeLanes(laptop, PROJECT, { action: 'confirm', version: 1 });
    expect(!answer.ok && answer.error.code).toBe('version-conflict');
    expect(store.projectsState(laptop.daemonId).projects?.[0]?.laneSet).toEqual(lanes);
  });

  it('copes with a machine whose projects were never read, and drops an answer for a forgotten machine', async () => {
    const gate = deferred<void>();
    gate.resolve();
    const port = fakePort({
      lanes: async () => {
        await gate.promise;
        return boardOk({ laneSet: changed, ask: 'not-needed' });
      },
    });
    const { store } = open(port);
    expect((await store.changeLanes(laptop, PROJECT, { action: 'confirm', version: 1 })).ok).toBe(true);
    expect(store.projectsState(laptop.daemonId).projects).toBeNull();
    store.watchProjects(laptop);
    const pending = store.changeLanes(laptop, PROJECT, { action: 'confirm', version: 1 });
    store.clearDaemon(laptop.daemonId);
    expect((await pending).ok).toBe(true);
    expect(store.projectsState(laptop.daemonId).projects).toBeNull();
  });
});

describe('DaemonBoardStore odds and ends', () => {
  it('stops telling a listener once it unsubscribes', async () => {
    const { store } = open();
    let heard = 0;
    const stop = store.subscribe(() => {
      heard += 1;
    });
    store.watch(query, [laptop]);
    await flush();
    const before = heard;
    expect(before).toBeGreaterThan(0);
    stop();
    store.clearDaemon(laptop.daemonId);
    expect(heard).toBe(before);
  });

  it('drops a card watch with its machine and ignores that card’s late answer', async () => {
    const held = deferred<{ card: ReturnType<typeof boardTask>; laneSet: typeof lanes } | null>();
    const port = fakePort({ card: async () => await held.promise });
    const { store, environment } = open(port);
    store.watchTask(laptop, 'F1');
    await flush();
    store.clearDaemon(laptop.daemonId);
    held.resolve({ card: boardTask('F1'), laneSet: lanes });
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1').status).toBe('idle');
    expect(environment.pending()).toBe(0);
  });

  it('ignores a failing card read that comes back after its machine was forgotten', async () => {
    const held = deferred<null>();
    const port = fakePort({ card: async () => await held.promise });
    const { store } = open(port);
    store.watchTask(laptop, 'F1');
    await flush();
    store.clearDaemon(laptop.daemonId);
    held.reject(new Error('late'));
    await flush();
    expect(store.taskState(laptop.daemonId, 'F1').error).toBeNull();
  });
});

describe('DaemonBoardStore card ids', () => {
  it('reads the machine’s ids once, however many surfaces ask', async () => {
    const port = fakePort({ ids: async () => ['F1', 'F364'] });
    const { store } = open(port);
    expect(store.idsState(laptop.daemonId).status).toBe('idle');
    store.watchIds(laptop);
    store.watchIds(laptop);
    await flush();
    store.watchIds(laptop);
    expect([...(store.idsState(laptop.daemonId).ids ?? [])]).toEqual(['F1', 'F364']);
    expect(store.idsState(laptop.daemonId).status).toBe('ready');
    expect(store.idsState(workstation.daemonId).ids).toBeNull();
  });

  it('adds the ids a board.changed names, and tells the page once', async () => {
    const { store } = open(fakePort({ ids: async () => ['F1'] }));
    store.watchIds(laptop);
    await flush();
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    store.noteEvent(laptop.daemonId, event(['F1']));
    expect(told).toBe(0);
    store.noteEvent(laptop.daemonId, event(['F1', 'F2']));
    expect([...(store.idsState(laptop.daemonId).ids ?? [])]).toEqual(['F1', 'F2']);
    expect(told).toBe(1);
  });

  it('says a failed read, and reads again on the next ask', async () => {
    let answers = 0;
    const port = fakePort({
      ids: async () => {
        answers += 1;
        if (answers === 1) throw new Error('offline');
        return ['F1'];
      },
    });
    const { store } = open(port);
    store.watchIds(laptop);
    await flush();
    expect(store.idsState(laptop.daemonId)).toMatchObject({ status: 'error', error: 'offline', ids: null });
    store.watchIds(laptop);
    await flush();
    expect(store.idsState(laptop.daemonId)).toMatchObject({ status: 'ready', error: null });
    expect(answers).toBe(2);
  });

  it('keeps the ids it has while it re-reads, and ignores a read that is already running', async () => {
    const held = deferred<readonly string[]>();
    let reads = 0;
    const port = fakePort({
      ids: async () => {
        reads += 1;
        return reads === 1 ? ['F1'] : await held.promise;
      },
    });
    const { store } = open(port);
    store.watchIds(laptop);
    await flush();
    const again = store.refreshIds(laptop);
    const overlapping = store.refreshIds(laptop);
    expect([...(store.idsState(laptop.daemonId).ids ?? [])]).toEqual(['F1']);
    held.resolve(['F1', 'F2']);
    await Promise.all([again, overlapping]);
    expect(reads).toBe(2);
    expect([...(store.idsState(laptop.daemonId).ids ?? [])]).toEqual(['F1', 'F2']);
  });

  it('forgets a machine’s ids with it, and ignores a read or a failure that lands after', async () => {
    const held = deferred<readonly string[]>();
    const { store } = open(fakePort({ ids: async () => await held.promise }));
    store.watchIds(laptop);
    await flush();
    store.clearDaemon(laptop.daemonId);
    held.resolve(['F1']);
    await flush();
    expect(store.idsState(laptop.daemonId).status).toBe('idle');

    const failing = deferred<readonly string[]>();
    const second = open(fakePort({ ids: async () => await failing.promise })).store;
    second.watchIds(laptop);
    await flush();
    second.clearDaemon(laptop.daemonId);
    failing.reject(new Error('late'));
    await flush();
    expect(second.idsState(laptop.daemonId).error).toBeNull();
  });
});

describe('DaemonBoardStore start', () => {
  it('hands the start of a card to the port, on the machine that holds it', async () => {
    const started: string[] = [];
    const { store } = open(
      fakePort({
        start: async (machine, id, key) => {
          started.push(`${machine.daemonId}:${id}:${key}`);
          return boardOk({ card: id, ferret: 'worker', started: true });
        },
      }),
    );

    const result = await store.start(laptop, 'F1' as never, 'click-1');

    expect(started).toEqual([`${laptop.daemonId}:F1:click-1`]);
    expect(result).toEqual(boardOk({ card: 'F1', ferret: 'worker', started: true }));
  });
});

describe('DaemonBoardStore reads the Work lanes', () => {
  it('reads a task stored under a Work lane that the lane set does not name', async () => {
    const daemon = fakeDaemon([
      boardTask('F1', { laneId: 'doing', lane: 'doing' }),
      boardTask('F2', { laneId: 'implement', lane: 'doing' }),
    ]);
    const { store, port } = open(fakePort({ ...daemon.port }));
    const { key } = store.watch(query, [laptop]);
    await flush();
    expect(tasksOf(store, key, laptop.daemonId).toSorted()).toEqual(['F1:doing', 'F2:implement']);
    expect(pagesOf(port).some(call => call.includes('doing'))).toBe(true);
  });
});
