/** WHO BRINGS A DROPPED TASK BACK: the owner always; the ferret that dropped it, or a lead above that one; what the owner dropped, only the owner. Every name is invented. */
import { describe, expect, test } from 'bun:test';
import type { Task, TaskActor, TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { backSentence } from '../../../daemon/lib/work/bring-back.ts';
import { boardTask, ferretActor, MemoryBoardStore, NOW, world } from '../../support/board.ts';

const F1 = 'F1' as TaskId;
const OWNER = { kind: 'owner' } as const;
const ferret = (name: string) => ({ kind: 'ferret', ferret: name }) as const;

/** F1 of `lead`, held by `child`, dropped by `by`: `lead` is above `child`, `child` above `grandchild`, `stranger` is nobody's. */
const dropped = (by: TaskActor, extra: Task['history'] = []): Task => {
  const [created] = boardTask().history;
  return boardTask({
    id: F1,
    owner: 'lead',
    assignee: 'child',
    work: { kind: 'make', stage: 'dropped' },
    dropped: { reason: 'no', at: NOW },
    history: [
      created as Task['history'][number],
      { seq: 2, at: NOW, actor: by, type: 'staged', from: null, to: 'spec', reason: null, lane: 'doing' },
      ...extra,
      { seq: 2 + extra.length + 1, at: NOW, actor: by, type: 'dropped', reason: 'no' },
    ] as Task['history'],
  });
};
const bring = async (task: Task, by: Parameters<BoardService['act']>[2]) => {
  const ports = world({ store: new MemoryBoardStore([task]) });
  const service = new BoardService(ports);
  const said = await service.act(F1, { action: 'bring-back' }, by).then(
    () => 'back',
    (error: Error) => error.message,
  );
  return { said, task: ports.store.cards.get(F1) as Task };
};

describe('a dropped task brought back by a ferret', () => {
  test.each([
    ['the ferret that dropped it', ferret('child')],
    ['a lead above it', ferret('lead')],
    ['the owner', OWNER],
  ])('dropped by a ferret: %s brings it back, and the story says who', async (_who, caller) => {
    const { said, task } = await bring(dropped(ferretActor('child')), caller);
    expect(said).toBe('back');
    expect(task.dropped).toBeNull();
    expect(task.history.at(-1)?.actor).toMatchObject(
      caller.kind === 'owner' ? { kind: 'owner' } : { kind: 'ferret', ferret: caller.ferret },
    );
  });

  test.each([
    ['a ferret below it', ferret('grandchild')],
    ['a ferret nobody leads', ferret('stranger')],
  ])('%s is refused, and the sentence says who may', async (_who, caller) => {
    const { said, task } = await bring(dropped(ferretActor('child')), caller);
    expect(said).toBe('&F1 was dropped by child: only child, a lead above them or the owner brings it back');
    expect(task.dropped).not.toBeNull();
  });

  test.each([
    ['the lead', ferret('lead')],
    ['the ferret that holds it', ferret('child')],
  ])('what the OWNER dropped: %s is refused, only the owner brings it back', async (_who, caller) => {
    const { said, task } = await bring(dropped(OWNER), caller);
    expect(said).toBe('&F1 was dropped by the owner: only the owner brings it back');
    expect(task.dropped).not.toBeNull();
    expect((await bring(dropped(OWNER), OWNER)).said).toBe('back');
  });

  test('a drop nobody wrote down (the daemon’s own): a lead of the task brings it back, a stranger does not', async () => {
    const daemon = { kind: 'daemon' } as const;
    expect((await bring(dropped(daemon), ferret('lead'))).said).toBe('back');
    expect((await bring(dropped(daemon), ferret('stranger'))).said).toBe(
      '&F1 was dropped and nobody wrote down who dropped it: only a lead of the task or the owner brings it back',
    );
  });

  test('the ferret that has it reads who brought it back', async () => {
    const { task } = await bring(dropped(ferretActor('child')), ferret('lead'));
    expect(backSentence(task, undefined)).toStartWith('lead brought &F1');
  });
});
