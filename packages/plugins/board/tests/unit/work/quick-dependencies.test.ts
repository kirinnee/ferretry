import { describe, expect, it } from 'bun:test';
import { CardActionRequestSchema, PrLinkSchema, type PrLink, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/service.ts';
import { withEvent } from '../../../daemon/lib/board/task-actions.ts';
import { waitingOn } from '../../../daemon/lib/work/dependencies.ts';
import { doneAwaiting, mayFreeRecordedDone } from '../../../daemon/lib/work/recorded-done.ts';
import { quickStart, quickStartRefusal } from '../../../daemon/lib/work/quick-path.ts';
import { SLOT_WAIT_PREFIX } from '../../../daemon/lib/work/slot-wait.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import {
  AGENT_ASK,
  boardTask,
  DIRECTORY,
  FakeFocus,
  MemoryBoardStore,
  NOW,
  PROJECT,
  world,
} from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';

/** What the untriaged tasks here are a part of: a triaged task at work. */
const PART = { of: 'F9' as TaskId, reads: false };

const HEAD = 'a'.repeat(40);
const dependency = { task: { id: 'F1' }, until: 'build-after' } as const;
const helper = { kind: 'ferret', ferret: 'child' } as const;

/** F1 still at work: what F2 waits on. */
const blocker = (): Task => boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
/** F1 built: its `build-after` wait is freed. */
const built = (): Task => workTask({ kind: 'make', stage: 'built', milestones: { builtAt: NOW } }, { id: 'F1' });

const pr = (state: PrLink['state']): PrLink =>
  PrLinkSchema.parse({
    url: 'https://github.com/o/r/pull/2',
    number: 2,
    repo: 'o/r',
    state,
    draft: false,
    checks: 'passing',
    checksRevision: HEAD,
    mergedAt: state === 'merged' ? NOW : null,
    mergeSha: state === 'merged' ? HEAD : null,
    releasedIn: null,
    polledAt: NOW,
  });

/** F2: a quick task at work (a helper started it) that waits on F1. */
const working = (over: Partial<Task> = {}): Task => {
  const fresh = boardTask({ ask: AGENT_ASK, id: 'F2', assignee: 'child' });
  return {
    ...fresh,
    laneId: 'doing',
    work: quickStart(fresh, NOW, [], PART)?.work as Task['work'],
    dependsOn: [dependency],
    ...over,
  };
};

const withPrs = (task: Task, ...prs: PrLink[]): Task => ({ ...task, links: { ...task.links, prs } });
const recorded = (task: Task): Task => ({ ...task, work: { ...task.work, doneSignalledAt: NOW } });
const waits = [{ ref: { id: 'F1' } }];
const daemon = { now: NOW, actor: { kind: 'daemon' as const } };
const merging = {
  link: [],
  observed: [
    {
      ...{ url: 'https://github.com/o/r/pull/2', state: 'merged' as const, draft: false, checks: 'passing' as const },
      ...{ checksSha: HEAD, mergedAt: NOW, mergeSha: HEAD },
    },
  ],
  releases: [],
};

describe('a quick start keeps the dependency rule of an explicit stage move', () => {
  it('should refuse a helper’s claim of an untriaged card with an open build-after dependency, and leave it where it is', async () => {
    const waiting = boardTask({ ask: AGENT_ASK, id: 'F2', dependsOn: [dependency] });
    const ports = world({ store: MemoryBoardStore.ofParts([blocker(), waiting]), helpers: DIRECTORY });
    const service = new BoardService(ports);

    const refused = await service.act('F2', CardActionRequestSchema.parse({ action: 'claim' }), helper).then(
      () => undefined,
      (error: { code: string }) => error,
    );

    expect(refused?.code).toBe('blocked-by');
    const kept = await ports.store.get('F2');
    expect(kept?.work.stage).toBe('triage');
    expect(kept?.assignee).toBeNull();
  });

  it('should let a lead claim that card back from its helper: it has it, and the card stays in Triage while it waits', async () => {
    const waiting = boardTask({ ask: AGENT_ASK, id: 'F2', assignee: 'child', dependsOn: [dependency] });
    const ports = world({ store: MemoryBoardStore.ofParts([blocker(), waiting]), helpers: DIRECTORY });

    await new BoardService(ports).act('F2', CardActionRequestSchema.parse({ action: 'claim' }), {
      kind: 'ferret',
      ferret: 'lead',
    });

    const kept = await ports.store.get('F2');
    expect([kept?.assignee, kept?.work.stage]).toEqual(['lead', 'triage']);
  });

  it('should refuse a quick start of that card with the stage rules’ own reason, and write nothing', async () => {
    const { store, work } = workWorld([blocker(), boardTask({ ask: AGENT_ASK, id: 'F2', dependsOn: [dependency] })], {
      parts: true,
    });

    const refused = await work.quickStart('F2', helper).then(
      () => undefined,
      (error: { code: string; message: string }) => error,
    );

    expect(refused?.code).toBe('blocked-by');
    expect(refused?.message).toContain('waits on');
    expect(store.cards.get('F2')?.work.stage).toBe('triage');
    expect(store.cards.get('F2')?.assignee).toBeNull();
  });

  it('should start the card once its dependency is built', async () => {
    const { store, work } = workWorld([built(), boardTask({ ask: AGENT_ASK, id: 'F2', dependsOn: [dependency] })], {
      parts: true,
    });

    const started = await work.quickStart('F2', helper);

    expect(started?.work.stage).toBe('work');
    expect(store.cards.get('F2')?.assignee).toBe('child');
  });

  it('should say why in the pure rule, and only for a wait', () => {
    const fresh = boardTask({ ask: AGENT_ASK, id: 'F2' });

    expect(quickStartRefusal(fresh, NOW, waits)?.code).toBe('blocked-by');
    expect(quickStart(fresh, NOW, waits, PART)).toBeNull();
    expect(quickStartRefusal(fresh, NOW, [])).toBeNull();
    expect(quickStartRefusal(working(), NOW, waits)).toBeNull();
    expect(quickStart(fresh, NOW, [], PART)?.to).toBe('work');
  });
});

describe('the done of a lead is kept while a dependency or a PR holds it, and finishes when both clear', () => {
  const focused = () => {
    const focus = new FakeFocus();
    focus.focused.set('lead', { id: 'F2' });
    return focus;
  };

  it('should keep the done and build nothing while a dependency is open', async () => {
    const ports = world({ focus: focused(), store: new MemoryBoardStore([blocker(), working()]) });
    const service = new BoardService(ports);
    expect(stagedWork(working(), { stage: 'built' }, NOW, await waitingOn(working(), ports)).ok).toBe(false);

    const outcome = await service.signalDone('lead', 'finished my part');

    const stored = await ports.store.get('F2');
    expect(outcome?.task.work.stage).toBe('work');
    expect(stored?.work.stage).toBe('work');
    expect(stored?.work.doneSignalledAt).toBe(NOW);
    expect(stored?.work.milestones?.builtAt).toBeUndefined();
    // Kept once: what follows a write asks again, finds it held as before, and writes nothing.
    expect((ports.store as MemoryBoardStore).writes).toHaveLength(1);
  });

  it('should end nothing for a ferret that came with a task that was joined into this one, a lead of its own too', async () => {
    const focus = new FakeFocus();
    focus.focused.set('other', { id: 'F2' });
    const joined = async (id: string, ferret: string) => id === 'F2' && ferret === 'other';
    const ports = world({ focus, store: new MemoryBoardStore([built(), working()]), cameAlong: joined });

    const outcome = await new BoardService(ports).signalDone('other', 'my half is there');

    expect(outcome).toMatchObject({ reportOf: 'other', task: { work: { stage: 'work' } } });
    const stored = await ports.store.get('F2');
    expect([stored?.work.stage, stored?.work.doneSignalledAt]).toEqual(['work', undefined]);
    expect(JSON.stringify(stored?.history)).toContain('done: my half is there');
  });

  it('should finish the done at once when the dependency is already built', async () => {
    const ports = world({ focus: focused(), store: new MemoryBoardStore([built(), working()]) });

    const outcome = await new BoardService(ports).signalDone('lead', 'finished my part');

    expect(outcome?.task.work.stage).toBe('done');
    expect(outcome?.task.work.doneSignalledAt).toBeUndefined();
  });

  it('should end the wait for a slot with the done, and never write a second time what an older Board only noted', async () => {
    const waiting: Task = { ...working(), work: { ...working().work, stage: 'stalled', resumeTo: 'work' } };
    const full = withEvent(waiting, { type: 'note', text: `${SLOT_WAIT_PREFIX}full` }, daemon);
    const noted = withEvent(
      full,
      { type: 'note', text: 'done: my part' },
      { now: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' } },
    );
    const notes = (task: Task | undefined) =>
      task?.history.flatMap(event => (event.type === 'note' && event.text.startsWith('done') ? [event.text] : []));
    for (const [task, still] of [
      [full, undefined],
      [full, () => true],
      [noted, () => true],
    ] as const) {
      const ports = world({ focus: focused(), store: new MemoryBoardStore([built(), task]) });
      await new BoardService(ports).signalDone('lead', 'my part', still);
      const after = await ports.store.get('F2');
      expect([after?.work.stage, after?.work.resumeTo, notes(after)]).toEqual(['done', undefined, ['done: my part']]);
    }
    // Heard live, it is a done of its own: it is written, whatever stood there.
    const live = world({ focus: focused(), store: new MemoryBoardStore([built(), noted]) });
    await new BoardService(live).signalDone('lead', 'my part');
    expect(notes(await live.store.get('F2'))).toEqual(['done: my part', 'done: my part']);
  });

  it('should record a done on a built card whose dependency was added after the build', async () => {
    const task = working();
    const afterBuild = { ...task, work: { ...task.work, stage: 'built' as const, milestones: { builtAt: NOW } } };
    const ports = world({ focus: focused(), store: new MemoryBoardStore([blocker(), afterBuild]) });

    await new BoardService(ports).signalDone('lead', 'done');

    expect((await ports.store.get('F2'))?.work.stage).toBe('built');
    expect((await ports.store.get('F2'))?.work.doneSignalledAt).toBe(NOW);
  });

  it('should hold a recorded done for the dependency when the last PR merges, and finish it only when both clear', async () => {
    const task = withPrs(recorded(working()), pr('open'));
    const held = workWorld([blocker(), task]);
    await held.board.recordPullRequests('F2', merging);
    expect(held.store.cards.get('F2')?.work).toMatchObject({ stage: 'work', doneSignalledAt: NOW });
    const freed = workWorld([built(), task]);
    await freed.board.recordPullRequests('F2', merging);
    expect(freed.store.cards.get('F2')?.work.stage).toBe('done');
    expect(freed.store.cards.get('F2')?.laneId).toBe('done');
  });

  it('should finish a recorded done when its dependency settles, and not before', async () => {
    const owing = recorded(working());
    const { store, board } = workWorld([blocker(), owing]);

    await board.afterWrite({ kind: 'daemon' }, store.cards.get('F1') as Task, [PROJECT]);
    expect(store.cards.get('F2')?.work.stage).toBe('work');

    const settled = built();
    store.cards.set('F1', settled);
    await board.afterWrite({ kind: 'daemon' }, settled, [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('done');
    expect(store.cards.get('F2')?.laneId).toBe('done');
    expect(store.cards.get('F2')?.history.at(-1)).toMatchObject({ type: 'staged', to: 'done' });
  });

  it('should finish it just so while the card waits for a slot, and only then end the wait', async () => {
    const owing = recorded(working());
    const waiting: Task = { ...owing, work: { ...owing.work, stage: 'stalled', resumeTo: 'work' } };
    const { store, board } = workWorld([blocker(), waiting]);

    await board.afterWrite({ kind: 'daemon' }, store.cards.get('F1') as Task, [PROJECT]);
    expect(store.cards.get('F2')).toEqual(waiting);

    store.cards.set('F1', built());
    await board.afterWrite({ kind: 'daemon' }, built(), [PROJECT]);
    expect(store.cards.get('F2')?.work).toMatchObject({ stage: 'done' });
    expect(store.cards.get('F2')?.work.resumeTo).toBeUndefined();
  });

  it('should keep a recorded done while a PR of the card is still open, whatever the dependency does', async () => {
    const owing = withPrs(recorded(working()), pr('open'));
    const { store, board } = workWorld([built(), owing]);

    await board.afterWrite({ kind: 'daemon' }, built(), [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('work');
    expect(store.cards.get('F2')?.work.doneSignalledAt).toBe(NOW);
  });

  it('should finish a chain: a quick card whose done finishes frees the next recorded done', async () => {
    const second = recorded({ ...working({ id: 'F3' }), dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }] });
    const { store, board } = workWorld([blocker(), recorded(working()), second]);
    const settled = built();
    store.cards.set('F1', settled);

    await board.afterWrite({ kind: 'daemon' }, settled, [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('done');
    expect(store.cards.get('F3')?.work.stage).toBe('done');
  });

  it('should finish a recorded done when the card’s own dependency is removed', async () => {
    const free = { ...recorded(working()), dependsOn: [] };
    const { store, board } = workWorld([free]);

    await board.afterWrite({ kind: 'daemon' }, free, [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('done');
  });

  it('should warn and never fail the write that asked when the neighbours cannot be read', async () => {
    const { store, board, ports } = workWorld([blocker(), recorded(working())]);
    store.neighbourhood = async () => {
      throw new Error('the store is away');
    };
    const settled = built();

    await board.afterWrite({ kind: 'daemon' }, settled, [PROJECT]);

    expect(ports.warnings.join(' ')).toContain('could not finish the recorded done');
  });

  it('should leave a recorded done on an archived board where it is', async () => {
    const { store, board } = workWorld([built(), recorded(working())], { archived: async () => 'archived' });

    await board.afterWrite({ kind: 'daemon' }, built(), [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('work');
  });

  it('should leave a card that vanished between the read and the write', async () => {
    const { store, board } = workWorld([built(), recorded(working())]);
    const read = store.neighbourhood.bind(store);
    store.neighbourhood = async id => {
      const around = await read(id);
      store.cards.delete('F2');
      return around;
    };

    await board.afterWrite({ kind: 'daemon' }, built(), [PROJECT]);

    expect(store.cards.has('F2')).toBe(false);
  });

  it('should never fail the write that asked when the finish cannot be made', async () => {
    const { store, board, ports } = workWorld([recorded(working())]);
    store.cards.set('F2', { ...recorded(working()), dependsOn: [{ task: { id: 'F9' }, until: 'build-after' }] });
    const settled = built();

    await board.afterWrite({ kind: 'daemon' }, { ...settled, id: 'F9' }, [PROJECT]);

    expect(store.cards.get('F2')?.work.stage).toBe('work');
    expect(ports.warnings).toEqual([]);
  });
});

describe('the pure rules of a recorded done', () => {
  it('should ask a neighbour only when a write may have settled something', () => {
    expect(mayFreeRecordedDone(recorded(working()))).toBe(true);
    expect(mayFreeRecordedDone(withPrs(working(), pr('merged')))).toBe(true);
    expect(mayFreeRecordedDone(built())).toBe(true);
    // an approved spec frees a spec-after wait wherever the blocker then sits (plans, or work: no merged PR, nothing built)
    expect(mayFreeRecordedDone(working({ dependsOn: [] }))).toBe(true);
    expect(
      mayFreeRecordedDone({ ...working(), dropped: { at: NOW, by: { kind: 'owner' }, reason: 'x' } as never }),
    ).toBe(true);
    expect(mayFreeRecordedDone(boardTask({ id: 'F4' }))).toBe(false);
  });

  it('should pick the settled card itself and its recorded dependents only', () => {
    const owing = recorded(working());
    const quiet = working({ id: 'F5' });
    const elsewhere = recorded(working({ id: 'F6', dependsOn: [] }));

    expect(doneAwaiting(blocker(), [blocker(), owing, quiet, elsewhere]).map(task => task.id)).toEqual(['F2']);
    expect(doneAwaiting(elsewhere, [elsewhere, owing]).map(task => task.id)).toEqual(['F6']);
  });
});

describe('what a task waits on has come', () => {
  it('should be looked at in that very write, and only where somebody waits', async () => {
    const looks: string[] = [];
    const at = async (tasks: readonly Task[]) => {
      const ports = {
        ...world({ store: MemoryBoardStore.ofParts([...tasks]), helpers: DIRECTORY }),
        waits: () => void looks.push('look'),
      };
      await new BoardService(ports).afterWrite({ kind: 'daemon' }, tasks[0] as Task, [PROJECT]);
      return looks.splice(0);
    };
    const waiting = boardTask({ ask: AGENT_ASK, id: 'F2', dependsOn: [dependency] });
    expect(await at([built(), waiting])).toEqual(['look']);
    expect(await at([built(), boardTask({ ask: AGENT_ASK, id: 'F2' })])).toEqual([]);
    expect(await at([blocker(), waiting])).toEqual([]);
    // the waiting task itself: seen the moment its wait is put, not at a later write of it
    const put = withEvent(waiting, { type: 'depended', task: { id: 'F1' }, until: 'build-after' }, daemon);
    expect(await at([put, blocker()])).toEqual(['look']);
    const later = { now: new Date(Date.parse(NOW) + 1000).toISOString(), actor: daemon.actor };
    const noted = withEvent(put, { type: 'note', text: 'more' }, later);
    expect(await at([noted, blocker()])).toEqual([]);
  });
});
