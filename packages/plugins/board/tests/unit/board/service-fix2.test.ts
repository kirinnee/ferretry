/**
 * B2 fix round 2 (rv2): the outbox says when an effect dies and never makes a user's act wait on other cards' retries,
 * the child-page cursor never skips events, and the reads that want one card or only lanes read no more than that.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  type Task,
  type TaskActionRequestInput,
  type TaskEvent,
  type TaskId,
} from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { historyCursor } from '../../../daemon/lib/board/working-index.ts';
import {
  boardTask,
  FakeReopen,
  ferretActor,
  MemoryBoardStore,
  NOW,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

const action = (input: TaskActionRequestInput) => CardActionRequestSchema.parse(input);
const owner = { kind: 'owner' } as const;

const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: new MemoryBoardStore(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};

const pending = (ports: { readonly store: MemoryBoardStore }, ...ids: string[]) => {
  for (const effectId of ids)
    ports.store.outbox.push({
      effect: { effectId, kind: 'board.weird', payload: { id: 'F1', seq: 1, by: 'owner' } },
      attempts: 0,
      dueAt: 0,
      dead: false,
    });
};

describe('an effect that runs out of tries', () => {
  it('should be said once, when its release kills it, and never again', async () => {
    // Arrange: the store kills an effect on its second try.
    const { ports, service } = serviceWith([boardTask()]);
    ports.store.maxAttempts = 2;
    pending(ports, 'weird-1');

    // Act: two tries, then a drain with nothing left to claim.
    await service.drainEffects();
    for (const entry of ports.store.outbox) entry.dueAt = 0;
    await service.drainEffects();
    await service.drainEffects();

    // Assert
    const said = ports.warnings.filter(line => line.includes('ran out of tries'));
    should(said).have.length(1);
    should(said[0]).containEql('weird-1');
    should(said[0]).containEql('board.weird');
  });

  it('should report a release that fails, and keep draining', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);
    ports.store.releaseEffect = async () => {
      throw new Error('the outbox is read-only');
    };
    pending(ports, 'weird-1');

    // Act
    await service.drainEffects();

    // Assert
    should(ports.warnings.some(line => line.includes('could not release weird-1: the outbox is read-only'))).equal(
      true,
    );
  });
});

describe('a user act and the outbox', () => {
  it('should deliver its own effect before it answers and leave another card’s retry for the background', async () => {
    // Arrange: another card's reopen message is due, and a sent-back move writes its own.
    const reopen = new FakeReopen();
    const { ports, service } = serviceWith(
      [boardTask({ id: 'F1', laneId: 'merged', assignee: 'child' }), boardTask({ id: 'F2' })],
      { reopen },
    );
    pending(ports, 'weird-other');

    // Act
    await service.act('F1', action({ action: 'move', to: 'implement', reason: 'not good' }), owner);

    // Assert: the act's own message went out inside the act.
    should(reopen.notices).have.length(1);
    // The other card's effect was leased and tried behind it (it is of an unknown kind, so it says so).
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    should(ports.warnings.some(line => line.includes('an effect of an unknown kind'))).equal(true);
  });

  it('should drain nothing for a write that causes no effect', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);
    pending(ports, 'weird-other');

    // Act
    await service.act('F1', action({ action: 'note', text: 'hi' }), owner);
    await new Promise<void>(resolve => setTimeout(resolve, 0));

    // Assert: another card's retry is the sweep tick's, not this act's.
    should(ports.warnings.some(line => line.includes('an effect of an unknown kind'))).equal(false);
    should(ports.store.outbox).have.length(1);
  });
});

describe('the child-page cursor', () => {
  const actor = ferretActor('lead');
  const at = (seq: number, type: 'note' | 'ordered'): TaskEvent =>
    type === 'note'
      ? { seq, at: NOW, actor, type, text: `n${String(seq)}` }
      : { seq, at: NOW, actor, type, from: null, to: 1 };
  const withHistory = (history: readonly TaskEvent[]): Task => boardTask({ history: [...history] });
  const created = boardTask().history[0] as TaskEvent;

  it('should name no cursor when the history opens at the beginning and nothing is cut', () => {
    should(historyCursor(withHistory([created, at(2, 'note'), at(3, 'note')]), 5)).eql({});
  });

  it('should stop at the unbroken run of the newest events, not at a structural event beyond a gap', () => {
    // The window kept created, a structural event at 40 and a tail of 2 (a halved read): 489 and 490.
    const task = withHistory([created, at(40, 'ordered'), at(489, 'note'), at(490, 'note')]);

    // The newest 5 would land on seq 40 and skip 41…488: the cursor is where the run ends, 489.
    should(historyCursor(task, 5)).eql({ historyBefore: 489 });
  });

  it('should take the newest n of a long unbroken run', () => {
    const run = Array.from({ length: 10 }, (_, index) => at(index + 11, 'note'));

    should(historyCursor(withHistory([created, ...run]), 4)).eql({ historyBefore: 17 });
  });

  it('should name no cursor when the whole history is in hand from seq 1', () => {
    should(historyCursor(withHistory([created, at(2, 'note'), at(3, 'note')]), 2)).eql({ historyBefore: 2 });
    should(historyCursor(withHistory([created]), 5)).eql({});
  });
});

describe('the reads that want less than the board', () => {
  it('should read only the named cards, and only the lanes of the boards asked for', async () => {
    // Arrange
    const { service } = serviceWith([boardTask({ id: 'F1' }), boardTask({ id: 'F2' })]);

    // Act
    const one = await service.snapshotOf(['F2' as TaskId]);
    const around = await service.snapshotAround('F1' as TaskId);
    const lanes = await service.laneSetsFor([PROJECT]);

    // Assert
    should(one.cards.map(task => task.id)).eql(['F2']);
    should(one.laneSets.has(PROJECT)).equal(true);
    should(around.cards.map(task => task.id)).eql(['F1']);
    should([...lanes.keys()]).eql([PROJECT]);
  });
});
