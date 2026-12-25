import { describe, it } from 'bun:test';
import should from 'should';
import { MAX_AGENDA_DETAIL_LENGTH } from '../../daemon/lib/protocol.ts';
import { stuckItem } from '../../daemon/lib/stuck-item.ts';
import {
  FIRST_LOOK_GRACE_MS,
  howLong,
  ITEM_PERIOD_MS,
  planStuckWork,
  stuckTitle,
  type RestingItem,
  type StuckMemory,
  type StuckPlanInput,
} from '../../daemon/lib/stuck-work.ts';
import { taskView } from './board-fixtures.ts';
import { session } from './sweep-harness.ts';

const T0 = Date.parse('2026-07-31T00:00:00.000Z');
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
/** A `doing` task is stale after two hours: that is one reminder period for it. */
const PERIOD = 120;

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
    items: [],
    fleet: [withParent('lead'), lead],
    memory: undefined,
    now: at(over.minutes),
    enabled: true,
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

  it('should tell the ferret’s lead once, after two reminder periods past its first look', () => {
    // Arrange
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const soon = plan({ minutes: 2 * PERIOD - 1, tasks: [stale()], memory });
    const due = plan({ minutes: 2 * PERIOD, tasks: [stale()], memory });

    // Assert
    should(soon.tell).be.empty();
    should(due.tell).have.length(1);
    should(due.tell[0]?.key).equal('task:F1');
    should(due.tell[0]?.sessionId).equal('lead');
    should(due.tell[0]?.message).containEql('&F1');
    should(due.tell[0]?.message).containEql('You lead that ferret');
    should(due.list).be.empty();
    should(due.tell[0]?.fallback.key).equal('task:F1');
  });

  it('should not tell the lead again once it was told, and list the task one period later', () => {
    // Arrange
    const told = memoryOf({ 'task:F1': { since: at(0), lead: at(2 * PERIOD) } });

    // Act
    const waiting = plan({ minutes: 3 * PERIOD - 1, tasks: [stale()], memory: told });
    const due = plan({ minutes: 3 * PERIOD, tasks: [stale()], memory: told });

    // Assert
    should(waiting.tell).be.empty();
    should(waiting.list).be.empty();
    should(due.tell).be.empty();
    should(due.list).have.length(1);
    should(due.list[0]?.line).containEql('&F1');
    should(due.list[0]?.line).containEql('did not move it when reminded');
    should(due.list[0]?.line).containEql('for 6 hours in Doing');
    should(due.list[0]?.line).not.containEql('worker');
    should(due.list[0]?.since).equal(at(0));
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

  it('should list a task at once when nobody above its ferret can be told, and again at the next look if the item was refused', () => {
    // Arrange
    const loner = session({ id: 'worker', status: 'running' });
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const stepped = plan({ minutes: 2 * PERIOD, tasks: [stale()], memory, fleet: [loner] });
    const retried = plan({
      minutes: 2 * PERIOD + 5,
      tasks: [stale()],
      memory: stepped.memory,
      fleet: [loner],
    });

    // Assert
    should(stepped.tell).be.empty();
    should(stepped.list.map(row => row.key)).eql(['task:F1']);
    should(stepped.memory.things['task:F1']).eql({ since: at(0), lead: at(2 * PERIOD) });
    should(retried.list.map(row => row.key)).eql(['task:F1']);
  });

  it('should never type into a lead the owner drives: straight to the item', () => {
    // Arrange
    const chat = session({ id: 'lead', status: 'running', mode: 'interactive' });
    const memory = memoryOf({ 'task:F1': { since: at(0) } });

    // Act
    const due = plan({ minutes: 2 * PERIOD, tasks: [stale()], memory, fleet: [withParent('lead'), chat] });

    // Assert
    should(due.tell).be.empty();
    should(due.list.map(row => row.key)).eql(['task:F1']);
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
  });

  it('should send a resting agenda item up on the same steps, one item period apart', () => {
    // Arrange
    const items: RestingItem[] = [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'worker', at: at(0) }];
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
    should(listed.list[0]?.line).containEql('has waited 12 hours on its ferret');
  });

  it('should say how long in whole units: under an hour, hours, then days', () => {
    should(howLong(59 * 60_000)).equal('under an hour');
    should(howLong(-5)).equal('under an hour');
    should(howLong(3_600_000)).equal('1 hour');
    should(howLong(5 * 3_600_000)).equal('5 hours');
    should(howLong(47 * 3_600_000)).equal('47 hours');
    should(howLong(72 * 3_600_000)).equal('3 days');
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

describe('the "Stuck work" item', () => {
  const row = (key: string, since: string, line = `${key} is stuck.`) => ({ key, line, since });

  it('should close when nothing is stuck', () => {
    should(stuckItem([])).be.undefined();
  });

  it('should say one thing in the singular and name its row', () => {
    // Act
    const item = stuckItem([row('task:F1', at(0), '&F1 “A” is stuck.')]);

    // Assert
    should(item?.subject).equal('One thing is stuck');
    should(item?.why).containEql('Its ferret was reminded');
    should(item?.context).equal('- &F1 “A” is stuck.');
  });

  it('should count several, oldest first, and say how many are not shown', () => {
    // Arrange
    const rows = Array.from({ length: 15 }, (_, index) => row(`task:F${index + 1}`, at(15 - index)));

    // Act
    const item = stuckItem(rows);

    // Assert
    should(item?.subject).equal(stuckTitle(15));
    should(item?.why).containEql('Their ferrets were reminded');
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
