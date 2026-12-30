/**
 * WHO TAKES A TASK OUT OF ITS DROP: the owner always; the ferret that dropped it, or a lead above that one; what the OWNER dropped, only the owner, and so
 * does a drop nobody can name any more. ONE function for the bring back and the stage move of a lead. Every name is invented.
 */
import { describe, expect, test } from 'bun:test';
import { type Task, type TaskActor, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { BoardService, type DroppedBy } from '../../../daemon/lib/board/index.ts';
import { backSentence } from '../../../daemon/lib/work/bring-back.ts';
import { boardTask, ferretActor, MemoryBoardStore, NOW, world } from '../../support/board.ts';

const F1 = 'F1' as TaskId;
const OWNER = { kind: 'owner' } as const;
const ferret = (name: string) => ({ kind: 'ferret', ferret: name }) as const;
const SPEC = workSpecOf({ version: 1, markdown: '## Goal\n\nit is said\n' });

/** F1 of `lead`, held by `child`, dropped by `by`; `notes`: later words in its story; `cut`: the drop is not in the story any more. */
const dropped = (by: TaskActor, options: { readonly notes?: number; readonly cut?: boolean } = {}): Task => {
  const [created] = boardTask().history;
  const note = (seq: number) => ({ seq, at: NOW, actor: OWNER, type: 'note', text: `later ${String(seq)}` });
  const drop = { seq: 3, at: NOW, actor: by, type: 'dropped', reason: 'no' };
  const later = Array.from({ length: options.notes ?? 0 }, (_, at) => note(4 + at));
  return boardTask({
    id: F1,
    owner: 'lead',
    assignee: 'child',
    work: { kind: 'make', stage: 'dropped', spec: SPEC },
    dropped: { reason: 'no', at: NOW },
    history: [
      created,
      { seq: 2, at: NOW, actor: by, type: 'staged', from: null, to: 'spec', reason: null, lane: 'doing' },
      ...(options.cut === true ? [] : [drop]),
      ...later,
    ] as Task['history'],
  });
};
interface Setup {
  readonly row?: DroppedBy;
  readonly joined?: boolean;
}
const bring = async (task: Task, by: Parameters<BoardService['act']>[2], setup: Setup = {}, requestId?: string) => {
  const store = new MemoryBoardStore([task]);
  if (setup.row !== undefined) store.droppers.set(F1, setup.row);
  const told: Task[] = [];
  const ports = world({
    store,
    ...(setup.joined === true ? { joined: async () => true } : {}),
    broughtBack: async each => void told.push(each),
  });
  const service = new BoardService(ports);
  const said = await service.act(F1, { action: 'bring-back' }, by, requestId).then(
    () => 'back',
    (error: Error) => error.message,
  );
  return { said, service, store, told, task: store.cards.get(F1) as Task };
};
const OWNER_ONLY =
  '&F1 was dropped by the owner: only the owner brings it back (on its page, or fy task bring-back F1)';
const NOBODY =
  '&F1 was dropped and nothing says by whom any more: only the owner brings it back (on its page, or fy task bring-back F1)';

describe('the row beside the drop says it', () => {
  test.each([
    ['the ferret that dropped it', ferret('child')],
    ['a lead above it', ferret('lead')],
    ['the owner', OWNER],
  ])('dropped by a ferret: %s brings it back, and the story says who', async (_who, caller) => {
    const { said, task } = await bring(dropped(ferretActor('child')), caller, {
      row: { kind: 'ferret', ferret: 'child' },
    });
    expect(said).toBe('back');
    expect(task.dropped).toBeNull();
    expect(task.history.at(-1)?.actor).toMatchObject(
      caller.kind === 'owner' ? { kind: 'owner' } : { kind: 'ferret', ferret: caller.ferret },
    );
  });

  test.each([
    [
      'a ferret below it: the one above it is asked by name',
      ferret('grandchild'),
      '&F1 was dropped by child, a lead above you: ask child',
    ],
    [
      'a ferret nobody leads',
      ferret('stranger'),
      '&F1 was dropped by child: only child, a lead above them, a lead of the task or the owner brings it back',
    ],
  ])('%s is refused, and the sentence says who may', async (_who, caller, sentence) => {
    const { said, task } = await bring(dropped(ferretActor('child')), caller, {
      row: { kind: 'ferret', ferret: 'child' },
    });
    expect(said).toBe(sentence);
    expect(task.dropped).not.toBeNull();
  });

  test.each([
    ['the lead', ferret('lead')],
    ['the ferret that holds it', ferret('child')],
  ])('what the OWNER dropped: %s is refused, only the owner brings it back', async (_who, caller) => {
    expect((await bring(dropped(OWNER), caller, { row: { kind: 'owner' } })).said).toBe(OWNER_ONLY);
    expect((await bring(dropped(OWNER), OWNER, { row: { kind: 'owner' } })).said).toBe('back');
  });

  test('a drop of the daemon’s own: a lead of the task brings it back, a stranger does not', async () => {
    const row = { kind: 'daemon' } as const;
    expect((await bring(dropped({ kind: 'daemon' }), ferret('lead'), { row })).said).toBe('back');
    expect((await bring(dropped({ kind: 'daemon' }), ferret('stranger'), { row })).said).toBe(
      '&F1 was dropped by the board itself: only a lead of the task or the owner brings it back',
    );
  });
});

describe('an OLD drop, with nothing written beside it', () => {
  test.each([
    ['the story whole', { notes: 0 }],
    ['thirty notes after it', { notes: 30 }],
  ])('what the owner dropped, with %s: a leading ferret is refused', async (_name, options) => {
    for (const caller of [ferret('lead'), ferret('child')])
      expect((await bring(dropped(OWNER, options), caller)).said).toBe(OWNER_ONLY);
    expect((await bring(dropped(OWNER, options), OWNER)).said).toBe('back');
  });

  test('the story no longer holds the drop: nothing says by whom, only the owner brings it back', async () => {
    for (const caller of [ferret('lead'), ferret('child')])
      expect((await bring(dropped(ferretActor('child'), { cut: true, notes: 30 }), caller)).said).toBe(NOBODY);
    expect((await bring(dropped(ferretActor('child'), { cut: true, notes: 30 }), OWNER)).said).toBe('back');
  });

  test('an OLDER drop left in the story never speaks for the newer one the task wears', async () => {
    // The ferret dropped it once (the story holds that), it was brought back, and the owner dropped it again: the story was cut after that, so the
    // only drop it holds is the old one, at another instant than the one the task wears.
    const old = dropped(ferretActor('child'));
    const newer = { ...old, dropped: { reason: 'no', at: '2027-02-01T09:00:00.000Z' } } as Task;
    for (const caller of [ferret('lead'), ferret('child')]) expect((await bring(newer, caller)).said).toBe(NOBODY);
    expect((await bring(newer, OWNER)).said).toBe('back');
  });

  test('a ferret drop: who leads the task NOW brings it back, a lead above the caller is asked by name', async () => {
    const row = { kind: 'ferret', ferret: 'child' } as const;
    // The task now belongs to another lead (it was handed over since the drop): that lead brings it back, a stranger of no standing does not.
    const handed = { ...dropped(ferretActor('child')), owner: 'stranger', assignee: 'stranger' } as Task;
    expect((await bring(handed, ferret('stranger'), { row })).said).toBe('back');
    expect((await bring(handed, ferret('grandchild'), { row })).said).toBe(
      '&F1 was dropped by child, a lead above you: ask child',
    );
    // A lead ABOVE the caller dropped it: that one is asked, even by the ferret that holds the task.
    const above = { kind: 'ferret', ferret: 'lead' } as const;
    expect((await bring(dropped(ferretActor('lead')), ferret('child'), { row: above })).said).toBe(
      '&F1 was dropped by lizzette, a lead above you: ask lizzette',
    );
    expect((await bring(dropped(ferretActor('lead')), ferret('lead'), { row: above })).said).toBe('back');
  });

  test('the story names a ferret: the rule for that ferret', async () => {
    const task = dropped(ferretActor('child'));
    expect((await bring(task, ferret('child'))).said).toBe('back');
    expect((await bring(task, ferret('lead'))).said).toBe('back');
    expect((await bring(task, ferret('stranger'))).said).toBe(
      '&F1 was dropped by child: only child, a lead above them, a lead of the task or the owner brings it back',
    );
  });
});

describe('nothing of the owner’s comes with a ferret’s bring back', () => {
  test('no yes to the plan, no word of his, the story says the ferret, and the move is the only event', async () => {
    const before = dropped(ferretActor('child'));
    const { said, task } = await bring(before, ferret('lead'), { row: { kind: 'ferret', ferret: 'child' } });
    expect(said).toBe('back');
    // The plan stands as it stood: unapproved before the drop, unapproved after it.
    expect(before.work.spec?.approved).toBeUndefined();
    expect(task.work.spec).toEqual(before.work.spec);
    expect(task.work.triage).toEqual(before.work.triage);
    // One new event, a move out of the drop by the ferret that did it: no note of the owner's, no word that stands for his.
    expect(task.history.slice(before.history.length)).toMatchObject([
      { type: 'staged', from: 'dropped', actor: { kind: 'ferret', ferret: 'lead' } },
    ]);
  });

  test('the same act sent twice does nothing twice', async () => {
    const task = dropped(ferretActor('child'));
    const store = new MemoryBoardStore([task]);
    store.droppers.set(F1, { kind: 'ferret', ferret: 'child' });
    const told: Task[] = [];
    const service = new BoardService(world({ store, broughtBack: async each => void told.push(each) }));
    await service.act(F1, { action: 'bring-back' }, ferret('lead'), 'press-1');
    const once = (store.cards.get(F1) as Task).history.length;
    await service.act(F1, { action: 'bring-back' }, ferret('lead'), 'press-1');
    expect((store.cards.get(F1) as Task).history).toHaveLength(once);
    expect(told).toHaveLength(1);
  });

  test('a task that was JOINED into another does not come back by this door, only by the Undo of its join', async () => {
    const { said, task } = await bring(dropped(ferretActor('child')), ferret('lead'), {
      row: { kind: 'ferret', ferret: 'child' },
      joined: true,
    });
    expect(said).toBe(
      '&F1 was joined into another task: only the Undo of the join takes it back (fy task merge --undo F1)',
    );
    expect(task.dropped).not.toBeNull();
  });
});

describe('one function for both doors', () => {
  test('the stage move of a lead is refused with the same sentence, and the story names who brought it back', async () => {
    const task = dropped(OWNER);
    const first = await bring(task, ferret('lead'));
    expect(await first.service.dropRefusal(ferret('lead'), task)).toBe(first.said);
    expect(await first.service.dropRefusal(OWNER, task)).toBeUndefined();
    const { task: back } = await bring(dropped(ferretActor('child')), ferret('lead'), {
      row: { kind: 'ferret', ferret: 'child' },
    });
    expect(backSentence(back, undefined)).toStartWith('lead brought &F1');
  });
});
