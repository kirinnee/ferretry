import { describe, it } from 'bun:test';
import should from 'should';
import { MAX_AGENDA_DETAIL_LENGTH } from '../../daemon/lib/protocol.ts';
import { stuckItem } from '../../daemon/lib/stuck-item.ts';
import {
  FIRST_LOOK_GRACE_MS,
  ITEM_PERIOD_MS,
  leadsHeard,
  planStuckWork,
  type RestingItem,
  type StuckMemory,
  type StuckPlanInput,
} from '../../daemon/lib/stuck-work.ts';
import { pacificOf } from '../../daemon/lib/time.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { taskView as baseTaskView } from './board-fixtures.ts';
import { session } from './sweep-harness.ts';

const T0 = Date.parse('2026-07-31T00:00:00.000Z');
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
/** A `doing` task is stale after two hours: that is one reminder period for it. */
const PERIOD = 120;

/** Every fixture card was made long before the Warden first looked: its only event is old. */
const oldHistory = [
  { seq: 1, at: at(-600), actor: { kind: 'ferret', ferret: 'lead' }, type: 'created', laneId: 'doing' },
] as never;
const taskView = (stored: Parameters<typeof baseTaskView>[0] = {}, derived: Parameters<typeof baseTaskView>[1] = {}) =>
  baseTaskView({ history: oldHistory, ...stored }, derived);

const lead = session({ id: 'lead', status: 'running' });
const withParent = (parent: string, over: Parameters<typeof session>[0] = { id: 'worker' }) => {
  const base = session(over);
  return { ...base, config: { ...base.config, parent } };
};

const stale = (id = 'F1', over: Parameters<typeof taskView>[0] = {}) =>
  taskView(
    { owner: 'worker', assignee: 'worker', ...over, id: id as never },
    { activity: 'stale', lastTouchedAt: at(0) as never },
  );

const memoryOf = (things: StuckMemory['things'], firstLook = at(0)): StuckMemory => ({ firstLook, things });

const plan = (over: Partial<StuckPlanInput> & { readonly minutes: number }) =>
  planStuckWork({
    tasks: [],
    held: [],
    items: [],
    letters: [],
    fleet: [withParent('lead'), lead],
    memory: undefined,
    now: at(over.minutes),
    enabled: true,
    mayNudge: true,
    clientName: 'fy',
    ...over,
  });

describe('stuck work: the way up for work its ferret did not move', () => {
  it('should only remember the first look, and tell nobody, however stale things already are', () => {
    // Arrange
    const tasks = Array.from({ length: 60 }, (_, index) => stale(`F${index + 1}`));

    // Act
    const first = plan({ minutes: 0, tasks });

    // Assert
    should(first.tell).be.empty();
    should(first.list).be.empty();
    should(first.memory.firstLook).equal(at(0));
    should(Object.keys(first.memory.things)).have.length(60);
    should(first.memory.things['task:F1']).eql({ since: at(0) });
  });

  it('should tell and list nothing inside the first hour, even for a thing seen long ago', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const early = plan({ minutes: FIRST_LOOK_GRACE_MS / 60_000 - 1, tasks: [stale()], memory });

    // Assert
    should(early.tell).be.empty();
    should(early.list).be.empty();
  });

  it('should tell the lead of the ferret that has the task, and not that ferret, once, after two periods past its first look', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) }, 'task:F2': { since: at(0) } });
    const chat = session({ id: 'lead', status: 'running', mode: 'interactive' });

    for (const above of [lead, chat]) {
      const look = (minutes: number) =>
        plan({ minutes, tasks: [stale(), stale('F2')], memory, fleet: [withParent('lead'), above] });

      // Act
      const soon = look(2 * PERIOD - 1);
      const due = look(2 * PERIOD);

      // Assert
      should([soon.tell, soon.list, due.list]).eql([[], [], []]);
      should(due.tell.map(each => [each.sessionId, each.keys])).eql([['lead', ['task:F1', 'task:F2']]]);
      should(due.tell[0]?.message).startWith('Things under you are stuck:\n- &F1 “');
    }
  });

  it('should tell a ferret nobody leads of its own tasks itself, once, after the same time, also one whose lead has ended', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) }, 'task:F2': { since: at(0) } });
    const tasks = [stale(), stale('F2')];

    for (const fleet of [
      [withParent('lead'), session({ id: 'lead', status: 'stopped' })],
      [session({ id: 'worker', mode: 'interactive' })],
    ]) {
      // Act
      const soon = plan({ minutes: 2 * PERIOD - 1, tasks, memory, fleet });
      const due = plan({ minutes: 2 * PERIOD, tasks, memory, fleet });

      // Assert
      should([soon.tell, soon.list]).eql([[], []]);
      should(due.tell.map(each => [each.sessionId, each.keys])).eql([['worker', ['task:F1', 'task:F2']]]);
      should(due.tell[0]?.message.split('\n')).have.length(5);
      should(due.tell[0]?.message).startWith('Tasks of yours stand still:\n- &F1 “');
      should(due.tell[0]?.message).containEql('it has not moved since Jul 30, 5:00 PM PDT (in Doing).');
      should(due.tell[0]?.message).containEql('fy task stage <id> <stage>');
      should(due.list).be.empty();
    }
  });

  it('should tell the lead at once of a ferret that ended in the middle of its work', () => {
    // Arrange
    const state = { turnState: 'working' as const, turnStateAt: at(59) };
    const ended = withParent('lead', { id: 'worker', status: 'stopped', state });

    // Act
    const due = plan({
      minutes: 61,
      tasks: [stale()],
      memory: memoryOf({ 'task:F1': { since: at(0) } }),
      fleet: [ended, lead],
    });

    // Assert
    should(due.tell.map(each => each.sessionId)).eql(['lead']);
  });

  it('should tell the ferret whose task it is first where another one, not below it, has it, then the one above the ferret that heard', () => {
    // Arrange: iris leads the task, moss has it.
    const task = stale('F1', { owner: 'iris', assignee: 'moss' });
    const iris = withParent('top', { id: 'iris' });
    const top = session({ id: 'top' });
    const reed = session({ id: 'reed' });
    const alone = session({ id: 'moss' });
    const led = withParent('reed', { id: 'moss' });
    const below = withParent('fern', { id: 'moss' });
    const fresh = memoryOf({ 'task:F1': { since: at(0) } });
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'iris' } });
    const itself = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'moss' } });
    const who = (minutes: number, memory: StuckMemory, fleet: StuckPlanInput['fleet']) =>
      plan({ minutes, tasks: [task], memory, fleet }).tell.map(each => each.sessionId);
    const ended = session({ id: 'iris', status: 'stopped' });

    // Act / Assert
    should(who(2 * PERIOD, fresh, [alone, iris, top])).eql(['iris']);
    should(who(2 * PERIOD, fresh, [led, reed, iris, top])).eql(['iris']);
    should(who(3 * PERIOD, told, [led, reed, iris, top])).eql(['top']);
    should(who(3 * PERIOD, itself, [alone, iris, top])).eql(['iris']);
    should(who(2 * PERIOD, fresh, [led, reed, ended])).eql(['reed']);
    should(who(2 * PERIOD, fresh, [alone, ended])).eql(['moss']);
    // One that stands above it hears in its turn: the nearest first.
    should(who(2 * PERIOD, fresh, [below, withParent('iris', { id: 'fern' }), iris, top])).eql(['fern']);
    const first = plan({ minutes: 2 * PERIOD, tasks: [task], memory: fresh, fleet: [alone, iris, top] });
    should(first.tell[0]?.message).containEql(': the ferret (id moss) has not moved it');
  });

  it('should tell the lead above a ferret that took the task over from its helper, never the two in turn', () => {
    // Arrange: olive owns the task, moss leads olive and has it.
    const task = stale('F1', { owner: 'olive', assignee: 'moss' });
    const olive = withParent('moss', { id: 'olive' });
    const led = [olive, withParent('top', { id: 'moss' }), session({ id: 'top' })];
    const alone = [olive, session({ id: 'moss' })];
    const look = (minutes: number, memory: StuckMemory, fleet: StuckPlanInput['fleet']) => {
      const seen = plan({ minutes, tasks: [task], memory, fleet });
      return [seen.tell.map(each => each.sessionId), seen.list.map(row => row.key)];
    };
    const fresh = memoryOf({ 'task:F1': { since: at(0) } });
    const told = (who: string) => memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: who } });

    // Act / Assert
    should(look(2 * PERIOD, fresh, led)).eql([['top'], []]);
    should(look(3 * PERIOD, told('top'), led)).eql([[], ['task:F1']]);
    should(look(2 * PERIOD, fresh, alone)).eql([['moss'], []]);
    should(look(3 * PERIOD, told('moss'), alone)).eql([[], ['task:F1']]);
  });

  it('should leave it to the board whether a task waits its turn: remembered and silent while held, told at once when the board calls it stale', () => {
    // Arrange: the board said for hours that the ferret works on another task, and says so no more.
    const working = [withParent('lead', { id: 'worker', state: { turnState: 'working', turnStateAt: at(0) } }), lead];
    const waits = { ...stale('F2'), activity: 'idle' as const };

    // Act
    const first = plan({ minutes: 3 * PERIOD, held: [waits], memory: memoryOf({}), fleet: working });
    const due = plan({
      minutes: 12 * PERIOD,
      tasks: [stale('F2')],
      memory: memoryOf(first.memory.things),
      fleet: working,
    });

    // Assert
    should([...first.tell, ...first.list]).eql([]);
    should(Object.keys(first.memory.things)).eql(['task:F2']);
    should(due.tell.map(each => [each.sessionId, each.keys])).eql([['lead', ['task:F2']]]);
  });

  it('should count only time in which it looked: a night asleep makes nothing older', () => {
    // Arrange: F1 has stood for an hour, then nobody looked for ten hours.
    const night = { ...memoryOf({ 'task:F1': { since: at(100) } }), lastLook: at(160) };
    const look = (minutes: number, memory: StuckMemory) => plan({ minutes, tasks: [stale()], memory });

    // Act
    const woke = look(760, night);
    const early = look(760 + 2 * PERIOD - 65, { ...woke.memory, lastLook: at(760 + 2 * PERIOD - 70) });
    const due = look(760 + 2 * PERIOD - 60, early.memory);

    // Assert
    should([...woke.tell, ...early.tell]).eql([]);
    should(woke.memory.asleep).eql([{ from: at(160), to: at(760) }]);
    should(due.tell.map(each => each.keys)).eql([['task:F1']]);
    // The words say the truth, not a time moved by the night, and a gap is forgotten two days after it, when nothing is older.
    should(due.tell[0]?.message).containEql(pacificOf(T0));
    const later = 760 + 2 * 24 * 60;
    should(look(765, { ...woke.memory, things: {} }).memory.asleep).have.length(1);
    should(look(later, { ...woke.memory, things: {}, lastLook: at(later - 5) }).memory.asleep).eql([]);
  });

  it('should tell of a real quiet day, looked at all along, once', () => {
    let memory: StuckMemory | undefined;
    const told: number[] = [];
    for (let minutes = 0; minutes <= 24 * 60; minutes += 5) {
      const look = plan({ minutes, tasks: [stale()], memory });
      memory = look.memory;
      if (look.tell.length > 0) {
        told.push(minutes);
        memory = { ...memory, things: { 'task:F1': { since: at(0), lead: at(minutes), told: 'lead' } } };
      }
    }
    should(told).eql([2 * PERIOD]);
  });

  it('should name to the board every task whose lead was told and lives, and no item and no task nobody was told about', () => {
    const memory = memoryOf({
      'task:F1': { since: at(0), lead: at(9), told: 'lead' },
      'task:F2': { since: at(0), lead: at(9) },
      'task:F3': { since: at(0) },
      'task:F4': { since: at(0), lead: at(9), told: 'ended' },
      'task:F5': { since: at(0), lead: at(9), told: 'gone' },
      'item:A1': { since: at(0), lead: at(9), told: 'lead' },
    });
    const fleet = [session({ id: 'lead', status: 'running' }), session({ id: 'ended', status: 'stopped' })];
    should(leadsHeard(memory, fleet, at(10)).told).eql([
      { task: 'F1', to: 'lead', at: at(9), hasTime: true },
      { task: 'F4', to: 'ended', at: at(9) },
      { task: 'F5', to: 'gone', at: at(9) },
    ]);
    should(leadsHeard(undefined, fleet, at(10)).told).eql([]);
  });

  it('should list the task of a ferret nobody leads when that ferret had its ten minutes, and say so', () => {
    // Arrange
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'worker' } });
    const look = (minutes: number) =>
      plan({ minutes, tasks: [stale()], memory: told, fleet: [session({ id: 'worker', mode: 'interactive' })] });

    // Act
    const waiting = look(2 * PERIOD + 9);
    const due = look(2 * PERIOD + 10);

    // Assert
    should([waiting.tell, waiting.list, due.tell]).eql([[], [], []]);
    should(due.list.map(row => row.key)).eql(['task:F1']);
    should(due.list[0]?.line).endWith(' It was told at Jul 30, 9:00 PM PDT.');
  });

  it('should tell the lead of a ferret that was told itself by an earlier build ten minutes after that', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'worker' } });

    // Act
    const soon = plan({ minutes: 2 * PERIOD + 9, tasks: [stale()], memory });
    const due = plan({ minutes: 2 * PERIOD + 10, tasks: [stale()], memory });

    // Assert
    should(soon.tell).be.empty();
    should(due.tell).have.length(1);
    should(due.tell[0]?.keys).eql(['task:F1']);
    should(due.tell[0]?.sessionId).equal('lead');
    should(due.tell[0]?.message).containEql('&F1');
    should(due.tell[0]?.message).startWith('One thing under you is stuck:');
    should(due.tell[0]?.message).containEql('(id worker)');
    should(due.tell[0]?.message).containEql('fy send <id>');
    should(due.tell[0]?.message).containEql('If the work is done, move the task on. Otherwise ask a ferret');
    should(due.list).be.empty();
    should(due.tell[0]?.fallbacks.map(row => row.key)).eql(['task:F1']);
  });

  it('should say to the lead that nobody was asked, when the task waits for the owner and no question is open', () => {
    const waits = (kind: string) => ({ kind, on: null, freedBy: 'owner', since: at(0), note: 'the key' });
    const look = (kind: string) =>
      plan({
        minutes: 2 * PERIOD,
        tasks: [stale('F1', { worldBlocks: [waits(kind)] as never })],
        memory: memoryOf({ 'task:F1': { since: at(0) } }),
      });
    const words = ' It waits for the owner, but no question is open, so nobody was asked.';

    should(look('decision').tell.map(each => each.sessionId)).eql(['lead']);
    should(look('decision').tell[0]?.message).containEql(words);
    should(look('decision').list).be.empty();
    should(look('access').tell[0]?.message).not.containEql(words);
  });

  it('should not tell the lead again once it was told, and list the task when it had its ten minutes', () => {
    // Arrange
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'lead' } });

    // Act
    const waiting = plan({ minutes: 2 * PERIOD + 9, tasks: [stale()], memory: told });
    const due = plan({ minutes: 2 * PERIOD + 10, tasks: [stale()], memory: told });

    // Assert
    should(waiting.tell).be.empty();
    should(waiting.list).be.empty();
    should(due.tell).be.empty();
    should(due.list).have.length(1);
    should(due.list[0]?.line).containEql('&F1');
    should(due.list[0]?.title).match(/^“.+” waits for .+$/u);
    should(due.list[0]?.line).containEql(
      'a ferret without a name has not moved it since Jul 30, 5:00 PM PDT (in Doing).',
    );
    should(due.list[0]?.line).containEql('Its lead a ferret without a name was told at Jul 30, 9:00 PM PDT.');
    should(due.list[0]?.line).not.containEql('worker');
    should(due.list[0]?.since).equal(at(0));
  });

  it('should tell the lead above the one that was told, ten minutes later, and the owner only after the last of them', () => {
    // Arrange: worker < lead < top
    const fleet = [withParent('lead'), withParent('top', { id: 'lead' }), session({ id: 'top' })];
    const told = (who: string, minutes: number) =>
      memoryOf({ 'task:F1': { since: at(0), lead: at(minutes), told: who } });
    const look = (minutes: number, memory: StuckMemory) => plan({ minutes, tasks: [stale()], memory, fleet });

    // Act
    const early = look(2 * PERIOD + 9, told('lead', 2 * PERIOD));
    const above = look(2 * PERIOD + 10, told('lead', 2 * PERIOD));
    const last = look(2 * PERIOD + 20, told('top', 2 * PERIOD + 10));

    // Assert
    should([early.tell, early.list]).eql([[], []]);
    should(above.tell.map(each => each.sessionId)).eql(['top']);
    should(above.tell[0]?.message).containEql('Its lead a ferret without a name was told at Jul 30, 9:00 PM PDT.');
    should(above.list).be.empty();
    should(last.tell).be.empty();
    should(last.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should keep a listed task listed while it stays stuck, and drop it the moment it moves', () => {
    // Arrange
    const listed = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), listed: at(3 * PERIOD) } });

    // Act
    const still = plan({ minutes: 5 * PERIOD, tasks: [stale()], memory: listed });
    const moved = plan({ minutes: 5 * PERIOD, tasks: [], memory: listed });

    // Assert
    should(still.list.map(row => row.key)).eql(['task:F1']);
    should(moved.list).be.empty();
    should(moved.memory.things).eql({});
  });

  it('should list a task at once when nobody can be told (the Warden may not type alone), and again at the next look if the item was refused', () => {
    // Arrange
    const loner = session({ id: 'worker', status: 'running' });
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const stepped = plan({ minutes: 2 * PERIOD, tasks: [stale()], memory, fleet: [loner], mayNudge: false });
    const retried = plan({
      minutes: 2 * PERIOD + 5,
      tasks: [stale()],
      memory: stepped.memory,
      fleet: [loner],
      mayNudge: false,
    });

    // Assert
    should(stepped.tell).be.empty();
    should(stepped.list.map(row => row.key)).eql(['task:F1']);
    should(stepped.memory.things['task:F1']).eql({ since: at(0), lead: at(2 * PERIOD) });
    should(retried.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should tell a lead the owner drives like any other, and list the task ten minutes later', () => {
    // Arrange
    const chat = session({ id: 'lead', status: 'running', mode: 'interactive' });
    const memory = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'worker' } });
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(3 * PERIOD), told: 'lead' } });
    const look = (minutes: number, from: StuckMemory) =>
      plan({ minutes, tasks: [stale()], memory: from, fleet: [withParent('lead'), chat] });

    // Act
    const due = look(3 * PERIOD, memory);
    const waiting = look(3 * PERIOD + 9, told);
    const listed = look(3 * PERIOD + 10, told);

    // Assert
    should(due.tell.map(message => message.sessionId)).eql(['lead']);
    should([due.list, waiting.tell, waiting.list, listed.tell]).eql([[], [], [], []]);
    should(listed.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should send a task whose ferret has ended straight up after the first hour, to its lead', () => {
    // Arrange
    const ended = withParent('lead', { id: 'worker', status: 'stopped' });
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const early = plan({ minutes: 59, tasks: [stale()], memory, fleet: [ended, lead] });
    const due = plan({ minutes: 61, tasks: [stale()], memory, fleet: [ended, lead] });

    // Assert
    should(early.tell).be.empty();
    should(due.tell.map(message => message.sessionId)).eql(['lead']);
  });

  it('should list a task whose ended ferret has no lead at once', () => {
    // Arrange
    const ended = session({ id: 'worker', status: 'stopped' });
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const due = plan({ minutes: 61, tasks: [stale()], memory, fleet: [ended] });

    // Assert
    should(due.tell).be.empty();
    should(due.list.map(row => row.key)).eql(['task:F1']);
    should(due.memory.things['task:F1']?.lead).equal(at(61));
  });

  it('should treat a ferret gone from the machine like an ended one', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const due = plan({ minutes: 61, tasks: [stale()], memory, fleet: [] });

    // Assert
    should(due.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should tell and list nothing while the Warden is off, but still remember what it sees', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const off = plan({ minutes: 10 * PERIOD, tasks: [stale()], memory, enabled: false });

    // Assert
    should(off.tell).be.empty();
    should(off.list).be.empty();
    should(off.memory.things['task:F1']).eql({ since: at(0) });
  });

  it('should ignore a task the board calls anything but stale, and a lane that is never stale', () => {
    // Arrange
    const idle = taskView({ owner: 'worker', assignee: 'worker' }, { activity: 'idle' });
    const proving = taskView(
      { owner: 'worker', assignee: 'worker', id: 'F2' as never, laneId: 'proving' },
      {
        activity: 'stale',
        lane: 'proving',
      },
    );

    // Act
    const result = plan({ minutes: 10 * PERIOD, tasks: [idle, proving] });

    // Assert
    should(result.memory.things).eql({});
  });

  it('should name a task for its owner when nobody is assigned', () => {
    // Arrange
    const unassigned = taskView(
      { owner: 'worker', assignee: null, id: 'F3' as never },
      { activity: 'stale', lane: 'doing', lastTouchedAt: at(0) as never },
    );
    const memory = memoryOf({ 'task:F3': { since: at(0) } });

    // Act
    const due = plan({ minutes: 2 * PERIOD, tasks: [unassigned], memory });

    // Assert
    should(due.tell.map(message => message.sessionId)).eql(['lead']);
    should(due.tell[0]?.message).containEql('(id worker)');
  });

  it('should give a triaged task nobody has begun the time of one in Triage, not the two hours of Spec', () => {
    // Arrange
    const work = { kind: 'make', stage: 'spec', triage: { size: 'small' } } as never;
    const owed = (assignee: string | null) =>
      taskView(
        { owner: 'worker', assignee, work, id: 'F3' as never },
        { activity: 'stale', lane: 'spec', lastTouchedAt: at(0) as never },
      );
    const memory = memoryOf({ 'task:F3': { since: at(0) } });
    const told = (minutes: number, assignee: string | null) =>
      plan({ minutes, tasks: [owed(assignee)], memory }).tell.map(message => message.sessionId);

    // Assert
    should(told(2 * PERIOD, 'worker')).eql(['lead']);
    should(told(2 * PERIOD, null)).eql([]);
    should(told(2 * 3 * 24 * 60, null)).eql(['lead']);
  });

  it('should send a resting agenda item up on the same steps, one item period apart', () => {
    // Arrange
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker' }];
    const memory = memoryOf({ 'item:a1': { since: at(0) } });
    const two = (2 * ITEM_PERIOD_MS) / 60_000;

    // Act
    const early = plan({ minutes: two - 1, items, memory });
    const toldLead = plan({ minutes: two, items, memory });
    const listed = plan({
      minutes: two + ITEM_PERIOD_MS / 60_000,
      items,
      memory: memoryOf({ 'item:a1': { since: at(0), lead: at(two) } }),
    });

    // Assert
    should(early.tell).be.empty();
    should(toldLead.tell).have.length(1);
    should(toldLead.tell[0]?.message).containEql('^A1');
    should(listed.list).have.length(1);
    should(listed.list[0]?.line).containEql(
      '^A1 “Which port?”: you replied, and a ferret without a name has not gone on with it since at least Jul 30, 5:00 PM PDT.',
    );
  });

  it('should name a task without a last touch by how long it has stood since it was made', () => {
    // Arrange
    const untouched = taskView(
      { owner: 'worker', assignee: 'worker', id: 'F4' as never },
      { activity: 'stale', lastTouchedAt: null },
    );
    const memory = memoryOf({ 'task:F4': { since: at(0) } });
    const ended = session({ id: 'worker', status: 'stopped' });

    // Act
    const due = plan({ minutes: 61, tasks: [untouched], memory, fleet: [ended] });

    // Assert
    should(due.list[0]?.line).containEql('&F4');
  });

  it('should keep the plan deterministic: rows come oldest first', () => {
    // Arrange
    const memory = memoryOf({
      'task:F1': { since: at(10), lead: at(1), listed: at(11) },
      'task:F2': { since: at(5), lead: at(1), listed: at(11) },
    });

    // Act
    const result = plan({ minutes: 10 * PERIOD, tasks: [stale('F1'), stale('F2')], memory });

    // Assert
    should(result.list.map(row => row.key)).eql(['task:F2', 'task:F1']);
  });
});

/** A session with a callsign, the way the fleet knows its ferrets by name. */
const named = (base: ReturnType<typeof session>, teammate: string) => ({
  ...base,
  config: { ...base.config, teammate },
});

describe('stuck work: a card whose ferret only woke for a message is not forgotten', () => {
  const quiet = (id = 'F1') =>
    taskView({ owner: 'worker', assignee: 'worker', id: id as never }, { activity: 'active' });

  it('should keep a remembered task the board no longer calls stale, and say nothing new about it', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const early = plan({ minutes: 5 * PERIOD, held: [quiet()], memory });

    // Assert
    should(early.tell).be.empty();
    should(early.list).be.empty();
    should(early.memory.things['task:F1']).eql({ since: at(0) });
  });

  it('should tell ONCE for a task stale, woken by a message, stale again, and woken again', () => {
    // Arrange
    const first = plan({ minutes: 0, tasks: [stale()] });
    const woken = plan({ minutes: PERIOD + 10, held: [quiet()], memory: memoryOf(first.memory.things) });
    const again = plan({ minutes: 2 * PERIOD + 20, tasks: [stale()], memory: memoryOf(woken.memory.things) });
    const wokenAgain = plan({ minutes: 3 * PERIOD, held: [quiet()], memory: memoryOf(again.memory.things) });

    // Act
    const toldOnce = [first, woken, again, wokenAgain].flatMap(step => step.tell);

    // Assert
    should(again.tell).have.length(1);
    should(toldOnce).have.length(1);
    should(wokenAgain.tell).be.empty();
  });

  it('should keep a row it already is while the card is only woken, and drop it when the card itself moves', () => {
    // Arrange
    const listed = memoryOf({
      'task:F1': { since: at(0), lead: at(2 * PERIOD), listed: at(3 * PERIOD) },
    });

    // Act
    const woken = plan({ minutes: 5 * PERIOD, held: [quiet()], memory: listed });
    const moved = plan({ minutes: 5 * PERIOD, memory: listed });

    // Assert
    should(woken.list.map(row => row.key)).eql(['task:F1']);
    should(moved.list).be.empty();
    should(moved.memory.things).eql({});
  });

  it('should begin again for a stale card with an event of its own after the Warden first saw it stuck (a change of lane is one)', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD) } });
    const staged = [
      { seq: 1, at: at(-600), actor: { kind: 'ferret', ferret: 'lead' }, type: 'created', laneId: 'doing' },
      { seq: 2, at: at(30), actor: { kind: 'ferret', ferret: 'lead' }, type: 'staged', laneId: 'doing' },
    ] as never;

    // Act
    const moved = plan({ minutes: 3 * PERIOD, tasks: [stale('F1', { history: staged })], memory });

    // Assert
    should(moved.tell).be.empty();
    should(moved.list).be.empty();
    should(moved.memory.things['task:F1']).eql({ since: at(3 * PERIOD) });
  });

  it('should say a held row has not moved "since at least" the first sight, never the slid-forward last touch', () => {
    // Arrange
    const listed = memoryOf({ 'task:F1': { since: at(0), lead: at(PERIOD), listed: at(3 * PERIOD) } });

    // Act
    const row = plan({ minutes: 5 * PERIOD, held: [quiet()], memory: listed }).list[0];

    // Assert
    should(row?.line).containEql('has not moved it since at least Jul 30, 5:00 PM PDT (in Doing).');
  });

  it('should not type to a lead when the owner does not let the Warden nudge alone: the owner is the lead', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const due = plan({ minutes: 2 * PERIOD, tasks: [stale()], memory, mayNudge: false });

    // Assert
    should(due.tell).be.empty();
    should(due.list.map(row => row.key)).eql(['task:F1']);
    should(due.memory.things['task:F1']).eql({ since: at(0), lead: at(2 * PERIOD) });
  });
});

describe('stuck work: what a lead is told, and what the owner reads', () => {
  it('should tell a lead ONE message for thirty finished helpers, naming ten and counting the rest', () => {
    // Arrange
    const ended = withParent('lead', { id: 'worker', status: 'stopped' });
    const ids = Array.from({ length: 30 }, (_, index) => `F${index + 1}`);
    const memory = memoryOf(Object.fromEntries(ids.map(id => [`task:${id}`, { since: at(0) }])));

    // Act
    const due = plan({ minutes: 61, tasks: ids.map(id => stale(id)), memory, fleet: [ended, lead] });

    // Assert
    should(due.tell).have.length(1);
    should(due.tell[0]?.keys).have.length(30);
    should(due.tell[0]?.fallbacks).have.length(30);
    const lines = due.tell[0]?.message.split('\n') ?? [];
    should(lines.filter(line => line.startsWith('- '))).have.length(10);
    should(lines).containEql('…and 20 more.');
    should(lines[0]).equal('Things under you are stuck:');
  });

  it('should tell each lead one message of its own', () => {
    // Arrange
    const left = withParent('lead-a', { id: 'worker-a', status: 'stopped' });
    const right = withParent('lead-b', { id: 'worker-b', status: 'stopped' });
    const memory = memoryOf({ 'task:F1': { since: at(0) }, 'task:F2': { since: at(0) } });

    // Act
    const due = plan({
      minutes: 61,
      tasks: [
        stale('F1', { owner: 'worker-a', assignee: 'worker-a' }),
        stale('F2', { owner: 'worker-b', assignee: 'worker-b' }),
      ],
      memory,
      fleet: [left, right, session({ id: 'lead-a' }), session({ id: 'lead-b' })],
    });

    // Assert
    should(due.tell.map(message => message.sessionId)).eql(['lead-a', 'lead-b']);
    should(due.tell.map(message => message.keys)).eql([['task:F1'], ['task:F2']]);
  });

  it('should name the ferret by its callsign and say when the lead was really told', () => {
    // Arrange
    const worker = named(withParent('lead', { id: 'worker' }), 'alvina');
    const boss = named(lead, 'bob');
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'lead' } });

    // Act
    const row = plan({
      minutes: 3 * PERIOD,
      tasks: [stale('F1', { title: 'Ship it' })],
      memory: told,
      fleet: [worker, boss],
    }).list[0];

    // Assert
    should(row?.line).equal(
      '&F1 “Ship it”: :alvina has not moved it since Jul 30, 5:00 PM PDT (in Doing). Its lead :bob was told at Jul 30, 9:00 PM PDT.',
    );
  });

  it('should name the lead that WAS told, even when it has ended since, and no lead at all when none was told', () => {
    // Arrange
    const worker = named(withParent('lead', { id: 'worker' }), 'alvina');
    const gone = named(session({ id: 'bob', status: 'stopped' }), 'bob');
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'bob' } });
    const untold = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD) } });

    // Act
    const withTold = plan({ minutes: 3 * PERIOD, tasks: [stale()], memory: told, fleet: [worker, lead, gone] }).list[0];
    const none = plan({ minutes: 3 * PERIOD, tasks: [stale()], memory: untold, fleet: [worker, lead, gone] }).list[0];

    // Assert
    should(withTold?.line).containEql('Its lead :bob was told at Jul 30, 9:00 PM PDT.');
    should(none?.line).not.containEql('was told');
  });

  it('should fit every title in one line of a phone, with only the name of the thing cut', () => {
    // Arrange
    const long = 'The page of a task shows the last three rounds of its checks with who did them';
    const memory = memoryOf({ 'task:F1': { since: at(0) }, 'task:F2': { since: at(0) } }, at(-600));
    const tasks = [stale('F1', { title: long }), stale('F2', { title: long })];
    const who = (status: 'stopped' | 'awaiting_user', name?: string) => {
      const view = session({ id: 'worker', status });
      return name === undefined ? view : named(view, name);
    };
    const titled = (view: WardenSessionView) =>
      plan({ minutes: 5 * PERIOD, tasks, memory, fleet: [view], mayNudge: false }).list;

    // Act
    const working = titled(who('awaiting_user', 'alvina'));
    const ended = titled(who('stopped', 'alvina'));
    const nameless = titled(who('stopped'));

    // Assert
    should(working[0]?.title).match(/^“The page of a task.*…” waits for :alvina$/u);
    should(ended[0]?.title).match(/^“The page.*…” waits: :alvina has ended$/u);
    should(nameless[0]?.title).match(/^“The.*…” waits: its ferret has ended$/u);
    should(stuckItem(working)?.subject).match(/^“The page.*…” and 1 more are stuck$/u);
    for (const rows of [working, ended, nameless])
      for (const text of [rows[0]?.title ?? '', stuckItem(rows)?.subject ?? ''])
        should(text.length).be.belowOrEqual(50);
  });

  it('should say an ended ferret has ended, for a task and for an agenda item, and never claim a lead was told where none was', () => {
    // Arrange
    const worker = named(session({ id: 'worker', status: 'stopped' }), 'alvina');
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker' }];
    const memory = memoryOf({ 'task:F1': { since: at(0) }, 'item:a1': { since: at(0) } }, at(-600));

    // Act
    const rows = plan({ minutes: 61, tasks: [stale('F1', { title: 'Ship it' })], items, memory, fleet: [worker] }).list;

    // Assert
    should(rows.map(row => row.line)).eql([
      '^A1 “Which port?”: you replied, but :alvina has ended.',
      '&F1 “Ship it”: :alvina has ended, and nobody has worked on it since Jul 30, 5:00 PM PDT (in Doing).',
    ]);
  });

  it('should make an agenda item of an ended ferret wait one hour from the first sight, then tell the lead in its own words', () => {
    // Arrange
    const worker = named(withParent('lead', { id: 'worker', status: 'stopped' }), 'alvina');
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker' }];
    const memory = memoryOf({ 'item:a1': { since: at(0) } }, at(-600));

    // Act
    const early = plan({ minutes: 59, items, memory, fleet: [worker, lead] });
    const due = plan({ minutes: 60, items, memory, fleet: [worker, lead] });

    // Assert
    should(early.tell).be.empty();
    should(early.list).be.empty();
    should(due.tell).have.length(1);
    should(due.tell[0]?.message).containEql(
      '^A1 “Which port?”: your ferret :alvina (id worker) has ended, and the owner’s answer waits for it.',
    );
  });

  it('should tell a lead of a live ferret that an item has waited since at least the first sight', () => {
    // Arrange
    const worker = named(withParent('lead', { id: 'worker' }), 'alvina');
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker' }];
    const memory = memoryOf({ 'item:a1': { since: at(0) } }, at(-600));
    const two = (2 * ITEM_PERIOD_MS) / 60_000;

    // Act
    const due = plan({ minutes: two, items, memory, fleet: [worker, lead] });

    // Assert
    should(due.tell[0]?.message).containEql(
      'your ferret :alvina (id worker) has not gone on with it since at least Jul 30, 5:00 PM PDT, and reminders did not help.',
    );
  });

  it('should word a task for its lead as ended or not moving', () => {
    // Arrange
    const ended = named(withParent('lead', { id: 'worker', status: 'stopped' }), 'alvina');
    const alive = named(withParent('lead', { id: 'worker' }), 'alvina');
    const memory = memoryOf({ 'task:F1': { since: at(0) } });
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), told: 'worker' } });

    // Act
    const gone = plan({ minutes: 61, tasks: [stale()], memory, fleet: [ended, lead] });
    const idle = plan({ minutes: 3 * PERIOD, tasks: [stale()], memory: told, fleet: [alive, lead] });

    // Assert
    should(gone.tell[0]?.message).containEql('your ferret :alvina (id worker) has ended, and the task is still open.');
    should(idle.tell[0]?.message).containEql(
      'your ferret :alvina (id worker) has not moved it since Jul 30, 5:00 PM PDT.',
    );
  });

  it('should cut only the title of a long row, keeping its closing quote and its facts', () => {
    // Arrange
    const listed = memoryOf({ 'task:F1': { since: at(0), lead: at(PERIOD), listed: at(3 * PERIOD) } });

    // Act
    const row = plan({ minutes: 5 * PERIOD, tasks: [stale('F1', { title: 'word '.repeat(120) })], memory: listed })
      .list[0];

    // Assert
    should(row?.line.length).be.belowOrEqual(300);
    should(row?.line).match(/^&F1 “word( word)*…”: /u);
    should(row?.line).containEql('(in Doing).');
  });

  it('should drop what was listed while the Warden is off, so the item comes back for it when the Warden is on', () => {
    // Arrange
    const listed = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD), listed: at(3 * PERIOD) } });

    // Act
    const off = plan({ minutes: 5 * PERIOD, tasks: [stale()], memory: listed, enabled: false });
    const on = plan({ minutes: 6 * PERIOD, tasks: [stale()], memory: off.memory });

    // Assert
    should(off.list).be.empty();
    should(off.memory.things['task:F1']).eql({ since: at(0), lead: at(2 * PERIOD) });
    should(on.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should say a time that cannot be read as a while ago', () => {
    // Arrange
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker' }];
    const listed = memoryOf({ 'item:a1': { since: 'not a time', lead: at(1), listed: at(2) } });

    // Act
    const row = plan({ minutes: 5 * PERIOD, items, memory: listed }).list[0];

    // Assert
    should(row?.line).containEql('since at least a while ago.');
  });
});

describe('the "Stuck work" item', () => {
  const row = (key: string, since: string, line = `${key} is stuck.`) => ({
    key,
    title: `${key} waits`,
    name: key,
    line,
    since,
  });

  it('should close when nothing is stuck', () => {
    should(stuckItem([])).be.undefined();
  });

  it('should name the one thing in its title and say its whole line in the box that is never cut', () => {
    // Act
    const item = stuckItem([row('task:F1', at(0), '&F1 “A” is stuck.')]);

    // Assert
    should(item?.subject).equal('task:F1 waits');
    should(item?.howToResolve).equal('&F1 “A” is stuck.');
    should(item?.why).equal('Tell the ferret to go on, or that it can drop it.');
    should(item?.context).equal('A thing leaves this item by itself when its work moves.');
  });

  it('should count several, oldest first, and say how many are not shown', () => {
    // Arrange
    const rows = Array.from({ length: 15 }, (_, index) => row(`task:F${index + 1}`, at(15 - index)));

    // Act
    const item = stuckItem(rows);

    // Assert
    should(item?.subject).equal('“task:F15” and 14 more are stuck');
    should(item?.howToResolve).equal('Tell each ferret to go on, or that it can drop it.');
    should(item?.why).equal('A thing leaves this item by itself when its work moves.');
    const lines = item?.context.split('\n') ?? [];
    should(lines[0]).containEql('task:F15');
    should(lines.at(-1)).equal('…and 3 more.');
    should(lines).have.length(13);
  });

  it('should drop whole rows, never cut one, when the body would not fit', () => {
    // Arrange
    const rows = Array.from({ length: 12 }, (_, index) =>
      row(`task:F${index + 1}`, at(index), `${'word '.repeat(60)}${index}`),
    );

    // Act
    const item = stuckItem(rows);

    // Assert
    should((item?.context ?? '').length).be.belowOrEqual(MAX_AGENDA_DETAIL_LENGTH);
    should(item?.context).containEql('more.');
  });
});
