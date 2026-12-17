/**
 * The clash settler (3487 round 6): WHEN it runs comes from what a write changed (`claimsMoved`), and WHAT it judges is the board
 * the merge gate reads (a closed helper of an open lead included), the scan and the re-judge through the same read.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { type BoardProjectId, type LaneSet, PrLinkSchema, type Task, type TaskId } from '../../../contract/index.ts';
import {
  claimsMoved,
  MAX_SETTLE_ROUNDS,
  settleBoard,
  type SettlerPorts,
} from '../../../daemon/lib/board/clash-settler.ts';
import { boardTask, lanes, NOW, PROJECT } from './support.ts';

const EARLY = '2026-01-01T00:00:00.000Z';
const LATE = '2026-12-01T00:00:00.000Z';
const laneSets: ReadonlyMap<BoardProjectId, LaneSet> = new Map([[PROJECT as BoardProjectId, lanes()]]);
const pr = (number: number) =>
  PrLinkSchema.parse({
    url: `https://github.com/o/r/pull/${String(number)}`,
    number,
    repo: 'o/r',
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: NOW,
  });
const linking = (number: number): Pick<Task, 'links'> => ({
  links: { prs: [pr(number)], branch: null, commits: [], docs: [] },
});

/** A board held in a map: `closed` cards are not in the open read (their lead's children are). */
const rig = (tasks: readonly Task[], closed: readonly string[] = []) => {
  const stored = new Map<string, Task>(tasks.map(task => [task.id, task]));
  const written: string[] = [];
  const told: string[] = [];
  const reads = { open: 0 };
  const ports: SettlerPorts = {
    store: {
      read: async () => {
        reads.open += 1;
        return { cards: [...stored.values()].filter(task => !closed.includes(task.id)), quarantined: [] };
      },
      childrenOf: async ids =>
        [...stored.values()].filter(task => task.parent !== null && ids.includes(task.parent.id as TaskId)),
      many: async ids => ids.flatMap(id => stored.get(id) ?? []),
    },
    machineId: 'M1',
    laneSetsOf: async () => laneSets,
    now: () => NOW,
    write: async (id, decide) => {
      const next = await decide(stored.get(id));
      if (next !== null) {
        stored.set(id, next);
        written.push(id);
      }
      return next;
    },
    written: async task => {
      told.push(task.id);
    },
  };
  return { stored, written, told, ports, reads };
};

describe('claimsMoved: what a write changed that the clash queue judges', () => {
  const base = boardTask({ id: 'F1', files: ['x.ts'] });

  it('should be false for the same task, and for a change the queue never reads', () => {
    should(claimsMoved(base, base)).be.false();
    should(claimsMoved(base, { ...base, title: 'another title' })).be.false();
  });

  it.each([
    ['a claim', { files: ['x.ts', 'y.ts'] }],
    ['a drop', { dropped: { at: NOW, by: { kind: 'owner' }, reason: 'no' } }],
    ['a reparent', { parent: { id: 'F9' } }],
    ['a wait', { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }],
    ['a PR link', linking(41)],
    ['a move to another lane', { laneId: 'done' }],
    ['a Work stage', { work: { stage: 'built' } }],
  ])('should be true for %s', (_name, change) => {
    should(claimsMoved(base, { ...base, ...(change as object) } as Task)).be.true();
  });
});

describe('settleBoard', () => {
  it('should write the claim wait of a task whose helper already CLOSED, read from the board the gate reads', async () => {
    // Arrange: F1 ships PR 41; its helper F2 (closed, so not in the open read) claimed x.ts first; F3 (PR 42) claimed it later
    const { ports, stored, written, told } = rig(
      [
        boardTask({ id: 'F1', ...linking(41), createdAt: EARLY }),
        boardTask({ id: 'F2', parent: { id: 'F1' }, files: ['x.ts'], createdAt: EARLY }),
        boardTask({ id: 'F3', ...linking(42), files: ['x.ts'], createdAt: LATE }),
      ],
      ['F2'],
    );

    // Act
    await settleBoard(ports);

    // Assert
    should((stored.get('F3') as Task).dependsOn.map(each => [each.task.id, each.until])).eql([['F1', 'shipped']]);
    should(written).eql(['F3']);
    should(told).eql(['F3']);
  });

  it('should write nothing when the board is already settled, and when no task claims', async () => {
    const claiming = rig([boardTask({ id: 'F1', files: ['x.ts'] }), boardTask({ id: 'F2', files: ['y.ts'] })]);
    const none = rig([boardTask({ id: 'F1' })]);

    await settleBoard(claiming.ports);
    await settleBoard(none.ports);

    should(claiming.written).eql([]);
    should(none.written).eql([]);
  });

  it('should leave a task that is gone, and go on with the next one (a skip, not the end of the walk)', async () => {
    // Arrange: F3 and F4 both need a wait; the first one's write finds its task gone
    const first = boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE });
    const second = boardTask({ id: 'F4', files: ['x.ts'], createdAt: LATE });
    const { ports, stored, written } = rig([boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY }), first, second]);
    const vanishing: SettlerPorts = {
      ...ports,
      write: async (id, decide) =>
        await ports.write(id, async current => await decide(id === 'F3' ? undefined : current)),
    };

    // Act
    await settleBoard(vanishing);

    // Assert
    should(written).eql(['F4']);
    should((stored.get('F3') as Task).dependsOn).eql([]);
  });

  it('should skip a task its in-write re-judge found settled, and stop when nothing else is unsettled', async () => {
    const { ports, written } = rig([
      boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY }),
      boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE }),
    ]);
    const racing: SettlerPorts = {
      ...ports,
      write: async (_id, decide) => await ports.write(_id, async current => await decide(current).then(() => null)),
    };

    await settleBoard(racing);

    should(written).eql([]);
  });

  it('should bound the walk of a rule that never ends', async () => {
    const { ports, reads } = rig([
      boardTask({ id: 'F2', files: ['x.ts'], createdAt: EARLY }),
      boardTask({ id: 'F3', files: ['x.ts'], createdAt: LATE }),
    ]);
    const changing: SettlerPorts = {
      ...ports,
      write: async (id, decide) => {
        await decide(undefined);
        return await ports.write(id, async current => ({ ...(current as Task), title: `${(current as Task).title}!` }));
      },
    };

    await settleBoard(changing);

    should(reads.open).equal(MAX_SETTLE_ROUNDS);
  });
});
