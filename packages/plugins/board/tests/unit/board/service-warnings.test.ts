import { describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, CardCreateRequestSchema, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { type BoardCaller, BoardService } from '../../../daemon/lib/board/index.ts';
import { AGENT_ASK, boardTask, FakeFocus, FakeParents, FakeProjects, MemoryBoardStore, world } from './support.ts';

/** A write that lands is never failed by what follows it: the announcement, the focus, the adoption each say so and go on. */
const ferret = (name: string): BoardCaller => ({ kind: 'ferret', ferret: name });
const claim = CardActionRequestSchema.parse({ action: 'claim' });
const PARENTS = { child: 'lead' };
const DIRECTORY = {
  leadOf: async (name: string) => (PARENTS as Record<string, string | undefined>)[name],
  addressOf: async (name: string) => (name === 'lead' ? 'lizzette' : name),
};

/** A part of a triaged task, held by the lead: claiming it takes the quick path, which moves its lane. */
const untriaged = () => boardTask({ owner: 'lead', ask: AGENT_ASK });

/** One the lead already triaged, waiting for a worker: claiming it only assigns it. */
const ready = () => boardTask({ owner: 'lead', assignee: null, laneId: 'ready' });

describe('what follows a write that landed', () => {
  it('should keep a claimed, already triaged task as it is: no quick start, no lane change', async () => {
    // Arrange
    const moves: string[] = [];
    const ports = world({
      store: new MemoryBoardStore([ready()]),
      parents: new FakeParents(PARENTS),
      helpers: DIRECTORY,
      moved: move => moves.push(`${move.from}>${move.to}`),
    });

    // Act
    const response = await new BoardService(ports).act('F1', claim, ferret('child'));

    // Assert
    should(response.card.assignee).equal('child');
    should(ports.store.cards.get('F1')?.history.at(-1)).match({ type: 'assigned', to: 'child' });
    should(moves).be.empty();
  });

  it('should say so and carry on when the announcement of a lane change throws', async () => {
    // Arrange
    const ports = world({
      store: MemoryBoardStore.ofParts([untriaged()]),
      parents: new FakeParents(PARENTS),
      helpers: DIRECTORY,
      moved: () => {
        throw new Error('listener broke');
      },
    });

    // Act
    const response = await new BoardService(ports).act('F1', claim, ferret('child'));

    // Assert
    should(response.card.assignee).equal('child');
    should(ports.warnings).containEql('board: the move of F1 could not be announced: Error: listener broke');
  });

  it('should say so and carry on when the ferret cannot be focused or the change cannot be published', async () => {
    // Arrange
    const ports = world({
      store: new MemoryBoardStore([ready()]),
      parents: new FakeParents(PARENTS),
      helpers: DIRECTORY,
      focus: new FakeFocus(new Set(['child']), true),
    });
    const publishing = {
      ...ports,
      changes: {
        changed: async () => {
          throw new Error('feed down');
        },
      },
    };

    // Act
    const response = await new BoardService(publishing).act('F1', claim, ferret('child'));

    // Assert
    should(response.card.assignee).equal('child');
    should(ports.warnings.some(line => /could not focus child on .*: config is read-only/u.test(line))).be.true();
    should(ports.warnings.some(line => /could not publish board\.changed for .*: feed down/u.test(line))).be.true();
  });

  it('should leave a new task Unfiled, and say why, when the ferret’s repository cannot be registered', async () => {
    // Arrange
    const ports = world({
      store: new MemoryBoardStore([]),
      projects: new FakeProjects(new Map([['lead', UNFILED_PROJECT_ID]])),
      adoption: {
        adopt: async () => {
          throw new Error('not a git repository');
        },
      },
    });
    const request = CardCreateRequestSchema.parse({
      kind: 'feature',
      title: 'Board store',
      ask: { text: 'build it', source: 'owner' },
    });

    // Act
    const response = await new BoardService(ports).create(request, ferret('lead'));

    // Assert
    should(response.card.projectId).equal(UNFILED_PROJECT_ID);
    should(ports.warnings).containEql('could not register the repository of lead: not a git repository');
  });
});
