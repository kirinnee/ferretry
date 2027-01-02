import { describe, it } from 'bun:test';
import type { TaskActor, Task, TaskEvent, TaskView } from '../../../contract/index.ts';
import should from 'should';
import {
  BoardSweep,
  type BoardSweepPorts,
  EMPTY_SWEEP_MEMORY,
  HELPER_ENDED_GRACE_MS,
  planSweep,
  type FerretRoster,
  type SweepBoard,
  type SweepMemory,
  type SweepMemoryStore,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, withLane, FakeSessions, liveSession, NOW, rosterOf } from './support.ts';
import { triage } from '../work/fixtures.ts';

const NOW_MS = Date.parse(NOW);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();
const EARLIER = ago(MINUTE);

const ferret = (ferret: string): TaskActor => ({ kind: 'ferret', name: ferret, ferret });

const view = (stored: Partial<Task> = {}, derived: Partial<TaskView> = {}): TaskView => ({
  ...withLane(boardTask(stored)),
  lastTouchedAt: null,
  touchedBy: null,
  activity: 'idle',
  rollup: {
    children: 0,
    byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
    active: 0,
    lastTouchedAt: null,
  },

  openAsks: [],
  blockedBy: [],
  blocks: [],
  shippedIn: null,
  ...derived,
});

const board = (...views: TaskView[]): SweepBoard => ({ views });

const created = (at = ago(HOUR)): TaskEvent => ({
  seq: 1,
  at,
  actor: ferret('lead'),
  type: 'created',
  laneId: 'new',
});

/** An event before the card numbers it. Distributed, so each event type keeps its own fields. */
type EventInput = TaskEvent extends infer Event ? (Event extends unknown ? Omit<Event, 'seq'> : never) : never;

/** The child task of the lead's task F1, worked by `child`, with these events after its creation. */
const childTask = (events: readonly EventInput[], stored: Partial<Task> = {}): Task => ({
  ...boardTask({ id: 'F2', parent: { id: 'F1' }, assignee: 'child', laneId: 'implement', ...stored }),
  history: [created(), ...events.map((event, index) => ({ ...event, seq: index + 2 }) as TaskEvent)],
});

const leadTask = view({ id: 'F1', laneId: 'spec' });

const everyone = rosterOf(['lead', 'child', 'other'].map(id => liveSession(id)));

/** A memory that has seen the child task up to its creation, with nothing blocking it. */
const sawChild = (mark: Partial<SweepMemory['seen'][string]> = {}): SweepMemory => ({
  format: 1,
  sweptAt: EARLIER,
  nudged: {},
  seen: { F1: { blockedBy: [] }, F2: { blockedBy: [], ...mark } },
});

/** Every go-ahead a plan has, as `recipient: text`. */
const sentTexts = (memory: SweepMemory, swept: SweepBoard, roster: FerretRoster = everyone) =>
  planSweep(memory, swept, roster, NOW).goAheads.map(each => `${each.lead}: ${each.message}`);

describe('the sweep plan: a task its helper left', () => {
  const lead = liveSession('lead');
  const gone = rosterOf([lead, liveSession('child', { lead: 'lead', status: 'stopped' })]);
  const long = ago(HELPER_ENDED_GRACE_MS);
  const held = (stored: Partial<Task> = {}, derived: Partial<TaskView> = {}) =>
    view(
      { id: 'F2', owner: 'lead', assignee: 'child', laneId: 'doing', ...stored },
      { lastTouchedAt: long, ...derived },
    );
  const left = (task: TaskView, roster = gone, memory = EMPTY_SWEEP_MEMORY, dispatching = false) =>
    planSweep(memory, board(task), roster, NOW, dispatching).left.map(each => `${each.ferret} left ${each.task.id}`);

  it('should name the task and the ferret that ended on it, once, however many ticks see it', () => {
    const plan = planSweep({ ...EMPTY_SWEEP_MEMORY, nudged: { 'F2:child': EARLIER } }, board(held()), gone, NOW);

    should(left(held())).eql(['child left F2']);
    should(plan.left).eql([]);
    should(plan.memory.nudged).eql({ 'F2:child': EARLIER });
  });

  it('should say it again when another ferret ends on it, and when the same one ran again in between', () => {
    const told = { ...EMPTY_SWEEP_MEMORY, nudged: { 'F2:other': EARLIER, 'F2:child': EARLIER } };

    should(left(held(), gone, { ...told, nudged: { 'F2:other': EARLIER } })).eql(['child left F2']);
    should(planSweep(told, board(held()), everyone, NOW).memory.nudged).eql({});
  });

  it('should say nothing while its ferret is there, blinks or cannot be read, or nobody was handed the task', () => {
    should(left(held(), everyone)).eql([]);
    should(left(held({}, { lastTouchedAt: ago(HELPER_ENDED_GRACE_MS - 1) }))).eql([]);
    should(left(held(), rosterOf([lead], ['child']))).eql([]);
    should(left(held({ assignee: null }))).eql([]);
    should(left(held({ owner: 'child' }))).eql([]);
  });

  it('should say nothing of a task that is not being worked, or that the scheduler looks after', () => {
    should(left(held({ laneId: 'done' }))).eql([]);
    should(left(held({ dropped: { reason: 'superseded', at: EARLIER } }))).eql([]);
    should(left(held({ work: { kind: 'make', stage: 'spec', triage: triage() }, assignee: null }))).eql([]);
    should(left(held(), gone, EMPTY_SWEEP_MEMORY, true)).eql([]);
  });
});

describe('the sweep plan: nothing by the clock', () => {
  it('should say nothing about a task that stood still for days, whoever has it', () => {
    const still = (id: string, assignee: string | null) =>
      view({ id, assignee, laneId: 'doing' }, { activity: 'stale', lastTouchedAt: ago(96 * HOUR) });

    const plan = planSweep(sawChild(), board(still('F1', null), still('F2', 'child')), everyone, NOW);

    should([plan.goAheads, plan.left]).eql([[], []]);
  });

  it('should keep what it saw of the open tasks alone', () => {
    const swept = board(
      view({ id: 'F1', laneId: 'doing' }, { blockedBy: [{ id: 'F7' }] }),
      view({ id: 'F2', laneId: 'done' }),
      view({ id: 'F3', dropped: { reason: 'superseded', at: EARLIER } }),
    );

    const { memory } = planSweep(
      { ...sawChild(), nudged: { F1: EARLIER }, reminded: { F1: 'lead' } },
      swept,
      everyone,
      NOW,
    );

    should(memory).eql({ format: 1, sweptAt: NOW, nudged: {}, seen: { F1: { blockedBy: ['/F7'] } } });
  });
});

describe('the sweep plan: no news', () => {
  it("should send nobody a child card's blocks, unblocks, drops, dones or asks", () => {
    // Arrange
    const child = view(
      childTask(
        [
          { at: EARLIER, actor: ferret('child'), type: 'blocked', reason: 'vendor' },
          { at: EARLIER, actor: ferret('child'), type: 'unblocked', reason: null },
        ],
        { laneId: 'built' },
      ),
      { blockedBy: [{ id: 'F9' }] },
    );
    const dropped = view(
      childTask([{ at: EARLIER, actor: ferret('child'), type: 'dropped', reason: 'superseded' }], {
        id: 'F3',
        dropped: { reason: 'superseded', at: EARLIER },
      }),
    );
    const fresh = view(childTask([], { id: 'F4', createdAt: NOW }));

    // Act
    const plan = planSweep(
      { ...sawChild(), seen: { ...sawChild().seen, F3: { blockedBy: [] } } },
      board(leadTask, child, dropped, fresh),
      everyone,
      NOW,
    );

    // Assert
    should(plan.goAheads).eql([]);
    should(plan.memory.seen).eql({ F1: { blockedBy: [] }, F2: { blockedBy: ['/F9'] }, F4: { blockedBy: [] } });
  });
});

describe('the sweep plan: a go-ahead once the last blocker ships', () => {
  const blockedChild = () =>
    view(
      childTask([], {
        dependsOn: [
          { task: { id: 'F9' }, until: 'shipped' },
          { task: { id: 'F8' }, until: 'released' },
          { task: { id: 'F7', machineId: 'mac' }, until: 'shipped' },
          { task: { id: 'F6' }, until: 'shipped', override: { by: 'owner', reason: 'fine', at: EARLIER } },
          { task: { id: 'F5' }, until: 'shipped' },
          { task: { id: 'F4' }, until: 'shipped' },
          { task: { id: 'F3' }, until: 'shipped' },
        ],
      }),
    );
  const blockers = [
    view({ id: 'F9', laneId: 'built' }),
    view({ id: 'F8', laneId: 'built' }, { shippedIn: { version: '4.110.0', tag: 'v4.110.0', at: EARLIER } }),
    view({ id: 'F4', laneId: 'doing' }),
    view({ id: 'F3', projectId: '33333333-3333-4333-8333-333333333333' }),
  ];
  const wasBlocked = sawChild({ blockedBy: ['/F9', '/F8', 'mac/F7', '/F6', '/F5', '/F4', '/F3'] });

  it('should plan one go-ahead for the dependent card, naming its lead and its holder and what shipped', () => {
    // Act
    const plan = planSweep(wasBlocked, board(leadTask, blockedChild(), ...blockers), everyone, NOW);

    // Assert
    should(plan.goAheads).eql([
      {
        cardId: 'F2',
        lead: 'lead',
        holder: 'child',
        message: '&F2 can go ahead: &F9 built, &F8 built.',
        key: `go-ahead.F2.${EARLIER}`,
      },
    ]);
  });

  it('should plan the go-ahead whoever is on it, also when nobody is or its helper has ended, and name the holder', () => {
    const swept = (assignee: string | null) => board(leadTask, { ...blockedChild(), assignee }, ...blockers);

    should(sentTexts(wasBlocked, swept(null))).have.length(1);
    should(sentTexts(wasBlocked, swept('child'), rosterOf([liveSession('lead')]))).have.length(1);
    const holders = (assignee: string | null) =>
      planSweep(wasBlocked, swept(assignee), everyone, NOW).goAheads.map(each => each.holder);
    should([holders(null), holders('child')]).eql([[null], ['child']]);
  });

  it('should name the next move only while the work has not begun', () => {
    const waiting = (stage: 'triage' | 'spec' | 'work') =>
      view(childTask([], { work: { kind: 'make', stage }, dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] }));
    const said = (stage: 'triage' | 'spec' | 'work') =>
      sentTexts(sawChild({ blockedBy: ['/F9'] }), board(leadTask, waiting(stage), ...blockers));

    should(said('triage')).eql(['lead: &F2 can go ahead: &F9 built (next: fy task stage F2 work).']);
    should(said('spec')).eql(['lead: &F2 can go ahead: &F9 built (next: fy task stage F2 work).']);
    should(said('work')).eql(['lead: &F2 can go ahead: &F9 built.']);
  });

  it('should tell nobody when the blockers left without shipping, or nothing changed', () => {
    // Arrange
    const unshipped = view(childTask([], { dependsOn: [] }));
    const stillBlocked = view(childTask([]), { blockedBy: [{ id: 'F9' }] });
    const swept = board(leadTask, blockedChild(), ...blockers);

    // Assert
    should(sentTexts(sawChild({ blockedBy: ['/F9'] }), board(leadTask, unshipped))).eql([]);
    should(sentTexts(sawChild({ blockedBy: ['/F9'] }), board(leadTask, stillBlocked))).eql([]);
    should(sentTexts(EMPTY_SWEEP_MEMORY, swept)).eql([]);
  });
});

// ---------------------------------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------------------------------

class MemoryStore implements SweepMemoryStore {
  written: SweepMemory[] = [];

  constructor(public current: SweepMemory = EMPTY_SWEEP_MEMORY) {}

  async read(): Promise<SweepMemory> {
    return this.current;
  }

  async write(memory: SweepMemory): Promise<void> {
    this.written.push(memory);
    this.current = memory;
  }
}

type Hearer = BoardSweepPorts['tell']['hearerOf'];

/** `hearerOf`: the one ferret the rule names for a go-ahead; by default the lead of its task. */
const tickWorld = (
  swept: SweepBoard,
  memory: SweepMemory,
  failing: ReadonlySet<string> = new Set(),
  roster: FerretRoster = everyone,
  hearerOf: Hearer = async go => go.lead,
) => {
  const sent: string[] = [];
  /** Every go-ahead message: who it went to and which tasks it carried. */
  const goAheads: { to: string; cards: string[] }[] = [];
  const warnings: string[] = [];
  const store = new MemoryStore(memory);
  const say = (ferret: string, line: string): void => {
    if (failing.has(ferret)) throw new Error('composer busy');
    sent.push(line);
  };
  const goAhead = (to: string, goes: readonly { readonly cardId: string }[]): void =>
    void goAheads.push({ to, cards: goes.map(each => each.cardId) });
  const ports: BoardSweepPorts = {
    board: { sweepBoard: async () => swept },
    sessions: new FakeSessions(roster),
    memory: store,
    tell: {
      hearerOf,
      goAhead: async (to, goes) => {
        say(to, `${goes.map(each => each.cardId).join('+')} -> ${to}: ${goes.map(each => each.message).join(' | ')}`);
        goAhead(to, goes);
      },
      due: async ({ lead, message, cardId }) => say(lead, `${cardId} -> ${lead}: ${message}`),
      left: async ({ task, ferret }) => say(ferret, `${ferret} left ${task.id}`),
    },
    clock: { now: () => NOW },
    diagnostics: { warn: message => warnings.push(message) },
  };
  return { sweep: new BoardSweep(ports), sent, goAheads, warnings, store };
};

describe('the sweep plan: a task that waits on something else too', () => {
  const NEXT_WEEK = new Date(NOW_MS + 7 * 24 * HOUR).toISOString();
  const child = (worldBlocks: readonly object[]) =>
    view(childTask([], { dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }], worldBlocks } as Partial<Task>));
  const built = view({ id: 'F9', laneId: 'built' });
  const asleep = {
    kind: 'snoozed',
    on: null,
    freedBy: 'by-hand',
    since: EARLIER,
    note: 'the shop opens',
    nudgeAt: NEXT_WEEK,
  };

  it('should hold the go-ahead while it is snoozed, and say it once that is over', () => {
    const during = planSweep(sawChild({ blockedBy: ['/F9'] }), board(leadTask, child([asleep]), built), everyone, NOW);
    const after = planSweep(during.memory, board(leadTask, child([]), built), everyone, NOW);
    const later = planSweep(after.memory, board(leadTask, child([]), built), everyone, NOW);

    should([during.goAheads, during.due]).eql([[], []]);
    should(after.goAheads.map(each => each.message)).eql(['&F2 can go ahead: &F9 built.']);
    should(later.goAheads).eql([]);
  });

  it('should not hold it once the time of the snooze has come', () => {
    const over = child([{ ...asleep, nudgeAt: EARLIER }]);
    const plan = planSweep(sawChild({ blockedBy: ['/F9'] }), board(leadTask, over, built), everyone, NOW);
    should(plan.goAheads).have.length(1);
  });
});

describe('the sweep plan: a time its lead named has come', () => {
  const wait = (over: object) => ({
    kind: 'snoozed',
    on: null,
    freedBy: 'by-hand',
    since: ago(HOUR),
    note: 'the shop opens',
    ...over,
  });
  const plan = (task: TaskView, memory = sawChild()) => planSweep(memory, board(leadTask, task), everyone, NOW);

  it('should tell the lead of a snoozed task once, with the command that ends the wait', () => {
    const task = view(childTask([], { worldBlocks: [wait({ nudgeAt: EARLIER })] } as Partial<Task>));
    const first = plan(task);

    should(first.due).eql([
      {
        cardId: 'F2',
        lead: 'lead',
        holder: 'child',
        message: '&F2 was snoozed until now: the shop opens (next: fy task unblock F2 --kind snoozed).',
        key: `due.F2.snoozed.${EARLIER}`,
        mark: `F2:due:snoozed:${EARLIER}`,
      },
    ]);
    const told = { ...first.memory, nudged: { [first.due[0]?.mark ?? '']: NOW } };
    const second = plan(task, told);
    should(second.due).eql([]);
    should(second.memory.nudged).eql(told.nudged);
  });

  it('should say nothing before the time, of a wait without one, or of a wait that is over', () => {
    for (const over of [
      { nudgeAt: new Date(NOW_MS + MINUTE).toISOString() },
      {},
      { nudgeAt: EARLIER, freedAt: EARLIER },
    ])
      should(plan(view(childTask([], { worldBlocks: [wait(over)] } as Partial<Task>))).due).eql([]);
  });

  it('should say of any other wait that it still stands, and name the task it waits on', () => {
    const world = view(
      childTask([], { worldBlocks: [wait({ kind: 'access', note: 'a key', nudgeAt: EARLIER })] } as Partial<Task>),
    );
    const dependsOn = [{ task: { id: 'F9' }, until: 'legal-review', nudgeAt: EARLIER }];
    const task = view(childTask([], { dependsOn } as Partial<Task>), { blockedBy: [{ id: 'F9' }] });
    const over = view(childTask([], { dependsOn } as Partial<Task>));

    should(plan(world).due.map(each => each.message)).eql([
      '&F2 still waits (access): a key. You asked to hear of it now.',
    ]);
    should(plan(task).due.map(each => each.message)).eql(['&F2 still waits on &F9. You asked to hear of it now.']);
    should(plan(over).due).eql([]);
  });

  it('should say a time that came long ago too, for the computer may have been off', () => {
    const nudgeAt = ago(3 * 24 * HOUR);
    for (const kind of ['access', 'snoozed'])
      should(plan(view(childTask([], { worldBlocks: [wait({ kind, nudgeAt })] } as Partial<Task>))).due).have.length(1);
  });
});

describe('a time that has come, told by the tick', () => {
  const asleep = { kind: 'snoozed', on: null, freedBy: 'by-hand', since: ago(HOUR), note: 'later', nudgeAt: EARLIER };
  const swept = board(leadTask, view(childTask([], { worldBlocks: [asleep] } as Partial<Task>)));

  it('should be said once, and kept as said', async () => {
    const { sweep, sent, store, warnings } = tickWorld(swept, sawChild());
    const first = await sweep.tick();
    const second = await sweep.tick();
    should([first.due, second.due]).eql([['F2'], []]);
    should(sent).eql(['F2 -> lead: &F2 was snoozed until now: later (next: fy task unblock F2 --kind snoozed).']);
    should((await store.read()).nudged).eql({ [`F2:due:snoozed:${EARLIER}`]: NOW });
    should(warnings).eql([]);
  });

  it('should be tried again at the next look when its lead could not be told', async () => {
    const failing = new Set(['lead']);
    const { sweep, sent, warnings } = tickWorld(swept, sawChild(), failing);
    should((await sweep.tick()).due).eql([]);
    should(warnings).eql(['could not tell lead that a time of &F2 has come: composer busy']);
    failing.clear();
    should((await sweep.tick()).due).eql(['F2']);
    should(sent).have.length(1);
  });
});

describe('a look at once', () => {
  const freed = view(childTask([], { dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] }));
  const swept = board(leadTask, freed, view({ id: 'F9', laneId: 'built' }));

  it('should say the go-ahead without waiting for the tick, once', async () => {
    const { sweep, sent } = tickWorld(swept, sawChild({ blockedBy: ['/F9'] }));
    await sweep.atOnce();
    await sweep.atOnce();
    await sweep.tick();
    should(sent).have.length(1);
  });

  it('should follow a look that runs, once for however many asked', async () => {
    const world = tickWorld(board(), EMPTY_SWEEP_MEMORY);
    const running = world.sweep.tick();
    await Promise.all([world.sweep.atOnce(), world.sweep.atOnce()]);
    await running;
    should(world.store.written).have.length(2);
  });
});

describe('the board sweep tick', () => {
  const freed = () => view(childTask([], { dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] }), { blockedBy: [] });
  const behind = (id: string, assignee: string) =>
    view({ id, owner: 'lead', assignee, laneId: 'doing' }, { lastTouchedAt: ago(HOUR) });
  const roster = rosterOf([
    liveSession('lead'),
    liveSession('child'),
    liveSession('other', { status: 'stopped' }),
    liveSession('gone', { status: 'stopped' }),
  ]);
  const swept = board(
    leadTask,
    freed(),
    view({ id: 'F9', laneId: 'built' }),
    behind('F5', 'other'),
    behind('F6', 'gone'),
  );

  it('should say the go-ahead and who left what, and remember both', async () => {
    const { sweep, sent, store } = tickWorld(swept, sawChild({ blockedBy: ['/F9'] }), new Set(), roster);

    const report = await sweep.tick();
    const again = await sweep.tick();

    should(report).eql({ unblocked: ['F2'], due: [], left: ['F5', 'F6'] });
    should(again).eql({ unblocked: [], due: [], left: [] });
    should(sent).eql(['F2 -> lead: &F2 can go ahead: &F9 built.', 'other left F5', 'gone left F6']);
    should(store.current.nudged).eql({ 'F5:other': NOW, 'F6:gone': NOW });
    should(store.current.seen.F2).eql({ blockedBy: [] });
    should(store.current.sweptAt).equal(NOW);
  });

  describe('who is told that a task can go ahead', () => {
    const shipped = view({ id: 'F9', laneId: 'built' });
    const freedTask = (id: string, assignee: string) =>
      view(childTask([], { id, assignee, dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] }), { blockedBy: [] });
    const was = (...ids: readonly string[]): SweepMemory => ({
      ...sawChild(),
      seen: { F1: { blockedBy: [] }, ...Object.fromEntries(ids.map(id => [id, { blockedBy: ['/F9'] }])) },
    });
    const by =
      (table: Readonly<Record<string, string | undefined>>): Hearer =>
      async go =>
        table[go.cardId];

    it('should send what one ship frees for one hearer as ONE message, and what it frees for another as its own', async () => {
      const swept = board(
        leadTask,
        freedTask('F2', 'child'),
        freedTask('F3', 'child'),
        freedTask('F4', 'other'),
        shipped,
      );
      const { sweep, sent, goAheads } = tickWorld(
        swept,
        was('F2', 'F3', 'F4'),
        new Set(),
        everyone,
        by({ F2: 'lead', F3: 'lead', F4: 'bo' }),
      );

      const report = await sweep.tick();

      should(report.unblocked).eql(['F2', 'F3', 'F4']);
      should(goAheads).eql([
        { to: 'lead', cards: ['F2', 'F3'] },
        { to: 'bo', cards: ['F4'] },
      ]);
      should(sent).eql([
        'F2+F3 -> lead: &F2 can go ahead: &F9 built. | &F3 can go ahead: &F9 built.',
        'F4 -> bo: &F4 can go ahead: &F9 built.',
      ]);
      // Said: nothing is said again at the next look.
      should((await sweep.tick()).unblocked).eql([]);
      should(sent).have.length(2);
    });

    it('should ask for the hearer of each task with its lead and its holder, and tell the one it names, never the lead beside', async () => {
      const asked: string[] = [];
      const swept = board(leadTask, freedTask('F2', 'child'), shipped);
      const { sweep, goAheads } = tickWorld(swept, was('F2'), new Set(), everyone, async go => {
        asked.push(`${go.cardId} lead=${go.lead} holder=${String(go.holder)}`);
        // An automatic holder that waits on it hears it for itself.
        return go.holder ?? go.lead;
      });

      await sweep.tick();

      should(asked).eql(['F2 lead=lead holder=child']);
      should(goAheads).eql([{ to: 'child', cards: ['F2'] }]);
    });

    it('should tell nobody when nobody hears it, and not ask again: the task shows that it is free', async () => {
      const swept = board(leadTask, freedTask('F2', 'child'), shipped);
      const { sweep, sent, store, warnings } = tickWorld(swept, was('F2'), new Set(), everyone, async () => undefined);

      should((await sweep.tick()).unblocked).eql(['F2']);
      should((await sweep.tick()).unblocked).eql([]);

      should([sent, warnings]).eql([[], []]);
      should(store.current.seen.F2).eql({ blockedBy: [] });
    });

    it('should try the whole message again at the next look when it could not be said, for every task of it', async () => {
      const swept = board(leadTask, freedTask('F2', 'child'), freedTask('F3', 'child'), shipped);
      const failing = new Set(['lead']);
      const { sweep, sent, warnings, store } = tickWorld(swept, was('F2', 'F3'), failing);

      should((await sweep.tick()).unblocked).eql([]);
      should(warnings).eql(['could not tell lead about &F2, &F3: composer busy']);
      should([store.current.seen.F2, store.current.seen.F3]).eql([{ blockedBy: ['/F9'] }, { blockedBy: ['/F9'] }]);
      failing.clear();
      should((await sweep.tick()).unblocked).eql(['F2', 'F3']);
      should(sent).have.length(1);
    });

    it('should try again when it could not be known who hears it, and tell the others meanwhile', async () => {
      const swept = board(leadTask, freedTask('F2', 'child'), freedTask('F3', 'child'), shipped);
      let known = false;
      const { sweep, sent, warnings } = tickWorld(swept, was('F2', 'F3'), new Set(), everyone, async go => {
        if (go.cardId === 'F2' && !known) throw new Error('not all ferrets could be read yet');
        return go.lead;
      });

      should((await sweep.tick()).unblocked).eql(['F3']);
      should(warnings).eql(['could not tell who hears of &F2: not all ferrets could be read yet']);
      known = true;
      should((await sweep.tick()).unblocked).eql(['F2']);
      should(sent).eql(['F3 -> lead: &F3 can go ahead: &F9 built.', 'F2 -> lead: &F2 can go ahead: &F9 built.']);
    });
  });

  it('should report what it could not say and carry on, so it is tried again', async () => {
    const world = tickWorld(swept, sawChild({ blockedBy: ['/F9'] }), new Set(['other', 'lead']), roster);

    const report = await world.sweep.tick();

    should(report).eql({ unblocked: [], due: [], left: ['F6'] });
    should(world.warnings).eql([
      'could not tell lead about &F2: composer busy',
      'could not say that &F5 was left: composer busy',
    ]);
    should(world.store.current.nudged).eql({ 'F6:gone': NOW });
    should(world.store.current.seen.F2).eql({ blockedBy: ['/F9'] });
  });

  it('should do nothing in a tick that overlaps a running one', async () => {
    // Arrange
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const world = tickWorld(board(), EMPTY_SWEEP_MEMORY);
    const read = world.store.read.bind(world.store);
    world.store.read = async () => {
      await gate;
      return await read();
    };

    // Act
    const first = world.sweep.tick();
    const second = await world.sweep.tick();
    release();
    await first;
    const third = await world.sweep.tick();

    // Assert
    should(second).eql({ unblocked: [], due: [], left: [] });
    should(third).eql({ unblocked: [], due: [], left: [] });
    should(world.store.written).have.length(2);
  });
});

describe('the board sweep tick: stacked work', () => {
  const withStack = (tick: (signal?: AbortSignal) => Promise<void>) => {
    const warnings: string[] = [];
    const store = new MemoryStore(EMPTY_SWEEP_MEMORY);
    const sweep = new BoardSweep({
      board: { sweepBoard: async () => board() },
      sessions: new FakeSessions(everyone),
      stack: { tick },
      memory: store,
      tell: {
        hearerOf: async go => go.lead,
        goAhead: async () => undefined,
        due: async () => undefined,
        left: async () => undefined,
      },
      clock: { now: () => NOW },
      diagnostics: { warn: message => warnings.push(message) },
    });
    return { sweep, warnings, store };
  };

  it('should keep the stack once per tick, with the tick’s own signal, before the memory is written', async () => {
    // Arrange
    const order: string[] = [];
    const { sweep, store } = withStack(async signal => {
      order.push(`stack:${String(signal?.aborted)}`);
    });
    const written = store.write.bind(store);
    store.write = async memory => {
      order.push('memory');
      await written(memory);
    };

    // Act
    await sweep.tick(new AbortController().signal);

    // Assert
    should(order).eql(['stack:false', 'memory']);
  });

  it('should say why the stack could not be kept and still finish the tick', async () => {
    // Arrange
    const { sweep, warnings, store } = withStack(async () => {
      throw new Error('the board is busy');
    });

    // Act
    await sweep.tick();

    // Assert
    should(warnings).eql(['could not keep the stacked tasks: the board is busy']);
    should(store.written).have.length(1);
  });

  it('should let a stopped tick stop instead of saying the stack failed', async () => {
    // Arrange
    const stop = new AbortController();
    const { sweep, warnings } = withStack(async () => {
      stop.abort();
      throw new Error('aborted');
    });

    // Act / Assert
    let outcome = 'ended';
    await sweep.tick(stop.signal).catch(() => (outcome = 'stopped'));
    should(outcome).equal('stopped');
    should(warnings).eql([]);
  });
});
