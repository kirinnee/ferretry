import { describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  CardCreateRequestSchema,
  type Task,
  type TaskId,
  type TaskActionRequestInput,
} from '../../../contract/index.ts';
import { BoardService, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { openWorking } from '../../../daemon/lib/board/working-index.ts';
import { boardTask, MemoryBoardStore, NOW, PROJECT, type ServiceWorld, world } from './support.ts';

const action = (input: TaskActionRequestInput) => CardActionRequestSchema.parse(input);
const owner = { kind: 'owner' } as const;
const lead = { kind: 'ferret', ferret: 'lead' } as const;

const serviceWith = (tasks: readonly Task[], overrides: Partial<ServiceWorld> = {}) => {
  const ports = world({ store: new MemoryBoardStore(tasks), ...overrides });
  return { ports, service: new BoardService(ports) };
};

describe('a write that carries a request id', () => {
  it('should stamp a write by who asked: the app, a ferret, or the daemon', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask()]);

    // Act
    await service.act('F1', action({ action: 'note', text: 'one' }), owner, 'r-owner');
    await service.act('F1', action({ action: 'note', text: 'two' }), { kind: 'owner', via: 'admin-token' }, 'r-admin');
    await service.act('F1', action({ action: 'note', text: 'three' }), lead, 'r-ferret');
    await service.act('F1', action({ action: 'note', text: 'three' }), lead, 'r-ferret');

    await service.act('F1', action({ action: 'note', text: 'four' }), { kind: 'daemon' }, 'r-daemon');

    // Assert: the retried one decided nothing.
    should(ports.store.cards.get('F1')?.history.filter(event => event.type === 'note')).have.length(4);
  });

  it('should answer a retried create from the first task and refuse a reserved id a task already holds', async () => {
    // Arrange
    const { ports, service } = serviceWith([boardTask({ id: 'F1' })]);
    const make = CardCreateRequestSchema.parse({ kind: 'feature', title: 'Once', ask: { text: 'x', source: 'owner' } });

    // Act
    const first = await service.create(make, lead, 'c-1');
    const again = await service.create(make, lead, 'c-1');
    const taken = await service
      .spawn('F1' as TaskId, make, { owner: 'lead', by: 'lead', focus: 'lead', projectId: PROJECT })
      .catch((error: unknown) => error);

    // Assert
    should(again.card.id).equal(first.card.id);
    should(ports.store.cards.size).equal(2);
    should(taken).be.instanceOf(BoardUnavailableError);
  });
});

describe('the open board a whole-board read derives from', () => {
  it('should fetch the dropped card an open card depends on, and the parent of what it fetched', async () => {
    // Arrange
    const store = new MemoryBoardStore([
      boardTask({ id: 'F1', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      boardTask({ id: 'F2', dropped: { reason: 'no', at: NOW }, parent: { id: 'F3' } }),
      boardTask({ id: 'F3', dropped: { reason: 'no', at: NOW } }),
    ]);

    // Act
    const working = await openWorking(store);

    // Assert
    should(working.cards.map(task => task.id).sort()).eql(['F1', 'F2', 'F3']);
  });
});
