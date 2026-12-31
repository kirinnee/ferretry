import { describe, it } from 'bun:test';
import should from 'should';
import type { PrLink, Task, TaskEvent } from '../../../contract/index.ts';
import {
  type ActivityInputs,
  BoardIndex,
  deriveActivities,
  type FerretLiveness,
  type LeadToldReader,
  type TaskAsks,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, liveSession, MACHINE, NOW, rosterOf } from './support.ts';

/** Why a task stands: each reason alone keeps a task that nobody touched from being stale or orphaned, and says one plain line. */

const NOW_MS = Date.parse(NOW);
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();

const made = (age: number): TaskEvent => ({
  seq: 1,
  at: ago(age),
  actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
  type: 'created',
  laneId: 'new',
});
const task = (age: number, over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F1', createdAt: ago(age), history: [made(age)], laneId: 'doing', assignee: 'child', ...over });

const read = (
  tasks: readonly Task[],
  ferrets: readonly FerretLiveness[] = [liveSession('lead'), liveSession('child', { lead: 'lead' })],
  over: { asks?: ReadonlyMap<string, TaskAsks>; told?: LeadToldReader } = {},
) => {
  const inputs: ActivityInputs = { cards: tasks, index: new BoardIndex(tasks, MACHINE), asks: over.asks ?? new Map() };
  const facts = deriveActivities(inputs, rosterOf(ferrets), NOW_MS, undefined, over.told).get('F1');
  return [facts?.activity, facts?.loopNow];
};

const pull = (over: Partial<PrLink> = {}): Partial<Task> => ({
  links: {
    prs: [
      {
        url: 'https://github.com/acme/app/pull/7',
        number: 7,
        repo: 'acme/app',
        state: 'open',
        draft: false,
        checks: 'pending',
        mergedAt: null,
        mergeSha: null,
        releasedIn: null,
        polledAt: ago(5 * 60_000),
        ...over,
      },
    ],
    branch: null,
    commits: [],
    docs: [],
  },
});
const world = (kind: string, more: object = {}): Partial<Task> =>
  ({ worldBlocks: [{ kind, on: null, freedBy: 'by-hand', since: ago(DAY), note: 'why', ...more }] }) as never;

const starting = (waitsFor?: string) =>
  liveSession('child', { status: 'starting', lead: 'lead', ...(waitsFor === undefined ? {} : { waitsFor }) });
const LINE = 'waits for memory, 2 ahead of it, starts by itself';

describe('why a task stands', () => {
  it('should call a task with none of the reasons stale, and say no line', () => {
    should(read([task(3 * HOUR)])).eql(['stale', undefined]);
  });

  it('should wait for a free place in its project, for days', () => {
    const full = task(4 * DAY, { work: { kind: 'make', stage: 'stalled', resumeTo: 'work' } as never });
    should(read([full])).eql(['idle', 'Waits for a free place in its project']);
  });

  it('should not wait for a place when its start was refused, until somebody moves it', () => {
    const refused = (after: number) =>
      task(20 * DAY, {
        work: {
          kind: 'act',
          stage: 'stalled',
          resumeTo: 'work',
          intent: { id: 1, key: 'k', outcome: { kind: 'refused', code: 'start-refused', why: 'five tries', after } },
        } as never,
      });
    should(read([refused(1)])).eql(['stale', undefined]);
    // Its one event came after the refusal: somebody moved it, and it is planned again.
    should(read([refused(0)])).eql(['idle', 'Waits for a free place in its project']);
  });

  it('should wait for the computer while its ferret stands in the line of starts, and say how many are ahead', () => {
    should(read([task(5 * HOUR)], [starting(LINE)])).eql(['idle', 'Waits for the computer, 2 ahead of it']);
    should(read([task(5 * HOUR)], [starting('waits for disk space, it is next, starts by itself')])).eql([
      'idle',
      'Waits for the computer, it is next',
    ]);
    // Another ferret has the task, and the helper that starts for it stands in the line.
    const helper = { ...starting(LINE), id: 'helper', focusCard: { id: 'F1' } } as FerretLiveness;
    should(read([task(5 * HOUR)], [liveSession('child'), helper])[1]).equal('Waits for the computer, 2 ahead of it');
  });

  it('should wait for the computer while the Board tries again to start a ferret on it, and only while it does', () => {
    const intent = (over: object) =>
      task(5 * HOUR, {
        work: {
          kind: 'make',
          stage: 'work',
          intent: { id: 'i', key: 'k', kind: 'start', at: ago(5 * HOUR), attempt: 0, ...over },
        } as never,
      });
    should(read([intent({ nextAt: ago(-60_000) })], [])).eql(['idle', 'Waits for the computer, and starts by itself']);
    for (const over of [
      {},
      { attempt: 2, nextAt: ago(0) },
      { nextAt: ago(2 * HOUR) },
      { nextAt: ago(0), outcome: { kind: 'done', at: NOW } },
    ])
      should(read([intent(over)], [])).eql(['orphaned', undefined]);
  });

  it('should take no other start and no other wait for the line', () => {
    should(read([task(5 * HOUR)], [starting()])).eql(['stale', undefined]);
    should(read([task(5 * HOUR)], [starting('a green build')])).eql(['stale', undefined]);
    should(read([task(5 * HOUR)], [liveSession('child', { waitsFor: LINE })])).eql(['stale', undefined]);
  });

  it('should begin its usual time when the ferret that waited starts', () => {
    const started = (hours: number) => [liveSession('child', { lastActivityAt: ago(hours * HOUR) })];
    should(read([task(5 * HOUR)], started(1))[0]).equal('idle');
    should(read([task(5 * HOUR)], started(3))[0]).equal('stale');
  });

  it('should wait for another task, also when its own ferret has ended', () => {
    const on = (id: string) => ({ task: { id }, until: 'shipped' as const });
    const first = task(HOUR, { id: 'F2' });
    const second = task(HOUR, { id: 'F3' });
    should(read([task(5 * DAY, { dependsOn: [on('F2')] }), first], [])).eql(['idle', 'Waits for another task']);
    should(read([task(5 * DAY, { dependsOn: [on('F2'), on('F3')] }), first, second])).eql([
      'idle',
      'Waits for 2 other tasks',
    ]);
  });

  it('should not take a wait that can never end for a reason: with nobody left it is orphaned', () => {
    const gone = task(HOUR, { id: 'F2', dropped: { reason: 'no', at: ago(HOUR) } });
    const waits = task(5 * DAY, { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    should(read([waits, gone], [])).eql(['orphaned', undefined]);
    should(read([waits, gone])).eql(['idle', undefined]);
  });

  it('should wait for the tests at GitHub while they run and somebody looks, and for no others', () => {
    should(read([task(5 * HOUR, pull())])).eql(['idle', 'Waits for the tests at GitHub']);
    for (const over of [
      { polledAt: ago(2 * HOUR) },
      { polledAt: null },
      { checks: 'passing' as const },
      { state: 'closed' as const },
    ])
      should(read([task(5 * HOUR, pull(over))])).eql(['stale', undefined]);
  });

  it('should wait for an answer: an open question about it, or for a day a block that names the owner', () => {
    const asks = new Map([['F1', { open: [{ ferret: 'lead', id: 'A9' }] }]]);
    should(read([task(5 * DAY)], undefined, { asks })).eql(['idle', 'Waits for an answer']);
    should(read([task(23 * HOUR, world('decision'))])).eql(['idle', 'Waits for an answer']);
    should(read([task(25 * HOUR, world('decision'))])).eql(['stale', undefined]);
    should(read([task(25 * HOUR, world('decision'))], undefined, { asks })).eql(['idle', 'Waits for an answer']);
    // Nobody lives who could ask, and no question is open: the owner would never hear of it.
    should(read([task(5 * DAY, world('decision'))], [])).eql(['orphaned', undefined]);
    should(read([task(5 * DAY)], [], { asks })).eql(['idle', 'Waits for an answer']);
  });

  it('should be silent until the date it was put off to, and while something else holds it', () => {
    should(read([task(5 * DAY, world('snoozed', { nudgeAt: ago(-HOUR) }))])).eql(['idle', 'Put off until a date']);
    should(read([task(5 * DAY, world('snoozed', { nudgeAt: ago(HOUR) }))])).eql(['stale', undefined]);
    should(read([task(23 * HOUR, world('access'))])).eql(['idle', 'Waits for something outside the board']);
    should(read([task(25 * HOUR, world('access'))])).eql(['stale', undefined]);
    // Put off as well: that date holds it, also when it waits for more than that.
    const later = world('snoozed', { nudgeAt: ago(-HOUR) }).worldBlocks ?? [];
    for (const kind of ['access', 'decision'])
      should(read([task(5 * DAY, { worldBlocks: [...later, ...(world(kind).worldBlocks ?? [])] })])[0]).equal('idle');
    should(read([task(5 * DAY, world('access'))], [])).eql(['orphaned', undefined]);
    should(read([task(5 * DAY, world('snoozed', { nudgeAt: ago(-HOUR) }))], [])[0]).equal('idle');
  });

  it('should believe its ferret that it waits or works on purpose, until the hour it named and a day at most', () => {
    const says = (word: object, age = 5 * HOUR) =>
      read([task(age)], [liveSession('child', { word: { does: 'waits', since: ago(HOUR), ...word } as never })]);
    const until = new Date(NOW_MS + HOUR).toISOString();
    should(says({ until })[1]).match(/^Its ferret waits until \w{3} \d+, \d+:\d\d [AP]M P[DS]T$/u);
    should(says({ until, does: 'works' })[1]).startWith('Its ferret works until ');
    should(says({ forWhom: 'mara' })).eql(['idle', 'Its ferret waits for Mara']);
    should(says({ forWhat: 'the shop\n to open' })).eql(['idle', 'Its ferret waits for: the shop to open']);
    should(says({ forWhat: 'x'.repeat(400) })[1]?.length).be.below(250);
    should(says({})).eql(['idle', 'Its ferret waits on purpose']);
    should(says({ forWhat: 'the end of a1b2c3d4-0e1f2a3b' })).eql(['idle', 'Its ferret waits on purpose']);
    // The hour has come, or a day is over: also for one that named an hour further away, or none.
    should(says({ until: ago(60_000) })).eql(['stale', undefined]);
    should(says({ since: ago(25 * HOUR), until })).eql(['stale', undefined]);
    should(says({ since: ago(25 * HOUR) })).eql(['stale', undefined]);
    // A word said again an hour ago begins no new day: nothing has happened on the task for longer than one.
    should(says({ until }, 23 * HOUR)[0]).equal('idle');
    should(says({ until }, 25 * HOUR)).eql(['stale', undefined]);
    should(says({}, 25 * HOUR)).eql(['stale', undefined]);
  });

  it('should be silent while its lead has its time, until that is over or something happens on it', () => {
    const told = (at: number, more: object = {}): LeadToldReader => ({
      of: id => (id === 'F1' ? { to: 'lead', at: ago(at), ...more } : undefined),
    });
    const hasTime = { hasTime: true };
    should(read([task(9 * HOUR)], undefined, { told: told(HOUR, hasTime) })).eql(['idle', 'Its lead was told']);
    should(read([task(9 * HOUR)], undefined, { told: told(HOUR) })).eql(['stale', undefined]);
    // Whoever names it forgot to end it: a day is the most.
    should(read([task(30 * HOUR)], undefined, { told: told(25 * HOUR, hasTime) })).eql(['stale', undefined]);
    // Something happened after the word: three hours ago, so its usual time is over again.
    const noted = task(9 * HOUR, {
      history: [made(9 * HOUR), { seq: 2, at: ago(3 * HOUR), actor: { kind: 'daemon' }, type: 'note', text: 'n' }],
    });
    should(read([noted], undefined, { told: told(4 * HOUR, hasTime) })).eql(['stale', undefined]);
    // Nobody is left on it, and a lead from beside was told: it is not called orphaned again while that one has its time.
    should(read([task(9 * HOUR)], [], { told: told(5 * HOUR, hasTime) })).eql(['idle', 'Its lead was told']);
    should(read([task(9 * HOUR)], [])).eql(['orphaned', undefined]);
  });

  describe('a ferret says that it has it', () => {
    const MINUTE = 60_000;
    type Step = readonly [age: number, by: string, event?: object];
    const event = ([age, by, over = { type: 'note', text: 'I have it' }]: Step, at: number): TaskEvent =>
      ({ seq: at + 2, at: ago(age), actor: { kind: 'ferret', name: by, ferret: by }, ...over }) as never;
    /** A task made thirty hours ago that nobody touched, and what its story says since. */
    const story = (...steps: readonly Step[]): Task =>
      task(30 * HOUR, { history: [made(30 * HOUR), ...steps.map(event)] });
    const child = (over: Partial<FerretLiveness>) => [
      liveSession('lead'),
      liveSession('child', { lead: 'lead', ...over }),
    ];
    const rested = (ms: number) => child({ lastActivityAt: ago(ms) });
    const WORKS = child({ status: 'working', focusCard: { id: 'F2' }, lastActivityAt: ago(20 * HOUR) });
    const HAS = ['idle', 'Child has it'];
    const OVER = ['stale', undefined];
    const said = story([3 * HOUR, 'child']);

    it('should hold for two hours after its last sign of work, and go on while it works on something else', () => {
      should(read([story([HOUR, 'child'])], rested(20 * HOUR))).eql(HAS);
      should(read([said], rested(HOUR))).eql(HAS);
      should(read([said], rested(2 * HOUR))).eql(OVER);
      should(read([said], WORKS)).eql(HAS);
    });

    it('should be over when it ends, unless it is back within a minute', () => {
      should(read([said], child({ status: 'stopped', lastActivityAt: ago(MINUTE / 2) }))).eql(HAS);
      should(read([said], child({ status: 'stopped', lastActivityAt: ago(2 * MINUTE) }))).eql(OVER);
      should(read([said], [])).eql(['orphaned', undefined]);
    });

    it('should stay when it moves to another login, and be over when that fails', () => {
      should(read([said], child({ status: 'starting', lastActivityAt: ago(MINUTE) }))).eql(HAS);
      should(read([said], child({ status: 'stopped', lastActivityAt: ago(5 * MINUTE) }))).eql(OVER);
    });

    it('should be over when its lead was told that it hangs or rests, until it says it anew', () => {
      const about = (age: number): LeadToldReader => ({
        of: () => undefined,
        about: id => (id === 'child' ? { at: ago(age) } : undefined),
      });
      should(read([said], WORKS, { told: about(HOUR) })[1]).equal(undefined);
      should(read([said], WORKS, { told: about(4 * HOUR) })).eql(HAS);
    });

    it('should be over when the task goes to another ferret or another lead, and a copy of the ferret does not have it', () => {
      const given = { type: 'assigned', from: 'child', to: 'mara' };
      const adopted = { ...given, adopted: { from: 'lead', reason: 'its lead has ended' } };
      for (const over of [given, adopted])
        should(read([story([3 * HOUR, 'child'], [150 * MINUTE, 'lead', over])], WORKS)[1]).not.equal(HAS[1]);
      should(read([said], [liveSession('lead'), { ...WORKS[1], id: 'copy' } as FerretLiveness])[1]).equal(undefined);
    });

    it('should be over when the task moves a stage, is put aside or is blocked', () => {
      const staged = (to: string) => ({ type: 'staged', from: 'work', to, reason: null });
      for (const over of [staged('built'), staged('parked'), { type: 'blocked', reason: 'a key is missing' }])
        should(read([story([3 * HOUR, 'child'], [150 * MINUTE, 'lead', over])], WORKS)[1]).not.equal(HAS[1]);
    });

    it('should hold while it waits on purpose, until the hour it named and a day at most', () => {
      const waits = (since: number, until: number) =>
        child({ lastActivityAt: ago(since), word: { does: 'waits', since: ago(since), until: ago(until) } });
      should(read([story([5 * HOUR, 'child'])], waits(4 * HOUR, -HOUR))).eql(HAS);
      should(read([story([5 * HOUR, 'child'])], waits(4 * HOUR, HOUR))).eql(OVER);
      should(read([story([25 * HOUR, 'child'])], waits(24 * HOUR, -HOUR))).eql(OVER);
    });

    it('should be over after a day in which it worked, but never on this task', () => {
      should(read([story([23 * HOUR, 'child'])], WORKS)).eql(HAS);
      should(read([story([25 * HOUR, 'child'])], WORKS)).eql(OVER);
      // Said anew it is still the same day, for nothing has happened on the task.
      should(read([story([25 * HOUR, 'child'], [HOUR, 'child'])], WORKS)).eql(OVER);
      // Something has: the day counts from there, and is over as any other, whether it says it again or not.
      const noted = (age: number): Step => [age, 'child', { type: 'note', text: 'the first half is in' }];
      should(read([story([25 * HOUR, 'child'], noted(2 * HOUR))], WORKS)).eql(HAS);
      should(read([story([25 * HOUR, 'child'], noted(2 * HOUR), [HOUR, 'child'])], WORKS)).eql(HAS);
      should(read([story([29 * HOUR, 'child'], noted(25 * HOUR))], WORKS)).eql(OVER);
      should(read([story([29 * HOUR, 'child'], noted(25 * HOUR), [HOUR, 'child'])], WORKS)).eql(OVER);
      // It ended the word: the day begins with the next one.
      const blocked: Step = [25 * HOUR, 'lead', { type: 'blocked', reason: 'a key is missing' }];
      should(read([story([29 * HOUR, 'child'], blocked, [HOUR, 'child'])], WORKS)).eql(HAS);
    });

    it('should count the day for the task: five ferrets that take turns have one between them', () => {
      const turns = (first: number): readonly Step[] =>
        ['ava', 'ben', 'cleo', 'dan', 'child'].flatMap((name, at): Step[] => [
          [first - at * 5 * HOUR, 'lead', { type: 'assigned', from: null, to: name }],
          [first - at * 5 * HOUR - MINUTE, name],
        ]);
      should(read([story(...turns(23 * HOUR))], WORKS)).eql(HAS);
      should(read([story(...turns(25 * HOUR))], WORKS)[1]).equal(undefined);
    });

    it('should begin a new day for the lead that was told that the day is over, and for nobody else', () => {
      const told: LeadToldReader = { of: () => ({ to: 'lead', at: ago(2 * HOUR) }) };
      const both = [liveSession('lead', { status: 'working' }), ...WORKS.slice(1)];
      should(read([story([27 * HOUR, 'child'], [HOUR, 'lead'])], both, { told })).eql(['idle', 'Lead has it']);
      should(read([story([20 * HOUR, 'child'], [HOUR, 'lead'])], both, { told })).eql(['idle', 'Lead has it']);
      // Its own ferret says it again after that: the day stays over, and the lead keeps its ten minutes.
      const again = story([27 * HOUR, 'child'], [HOUR, 'child']);
      should(read([again], WORKS, { told })).eql(OVER);
      const hasTime: LeadToldReader = { of: () => ({ to: 'lead', at: ago(2 * HOUR), hasTime: true }) };
      should(read([again], WORKS, { told: hasTime })).eql(['idle', 'Its lead was told']);
      // Without that word nobody begins one.
      should(read([story([27 * HOUR, 'child'], [HOUR, 'lead'])], both)[1]).equal(undefined);
      should(read([story([27 * HOUR, 'child'])], WORKS, { told })[1]).equal(undefined);
    });

    it('should not count the time in which the computer slept', () => {
      const slept: LeadToldReader = { of: () => undefined, asleep: () => [{ from: ago(11.5 * HOUR), to: ago(HOUR) }] };
      const evening = story([12 * HOUR, 'child']);
      should(read([evening], rested(12 * HOUR), { told: slept })).eql(['idle', 'Child has it']);
      should(read([evening], rested(12 * HOUR))).eql(OVER);
      should(read([story([26 * HOUR, 'child'])], WORKS, { told: slept })).eql(HAS);
    });

    it('should say nothing of a task that is over', () => {
      const dropped = { ...said, dropped: { reason: 'no', at: ago(HOUR), by: said.history[0]?.actor } } as Task;
      should(read([dropped], WORKS)).eql(['idle', undefined]);
    });

    it('should be no touch of the task: when it is over nobody waits another two hours', () => {
      should(read([story([HOUR, 'child'])], [])).eql(['orphaned', undefined]);
      should(read([story([HOUR, 'child'])], child({ status: 'stopped', lastActivityAt: ago(HOUR) }))).eql(OVER);
    });
  });

  it('should wait its turn while its ferret works on another task, for a day at most', () => {
    const busy = [liveSession('child', { status: 'working', focusCard: { id: 'F2' }, lead: 'lead' })];
    const other = task(HOUR, { id: 'F2' });
    const words = 'Its ferret works on something else first';
    should(read([task(23 * HOUR), other], busy)).eql(['idle', words]);
    should(read([task(25 * HOUR), other], busy)).eql(['stale', undefined]);
    // Its lead was told yesterday: the day counts from that word.
    const told: LeadToldReader = { of: () => ({ to: 'lead', at: ago(20 * HOUR) }) };
    should(read([task(40 * HOUR), other], busy, { told })).eql(['idle', words]);
    // One that may rest for three days waits no turn: its own time is longer.
    should(read([task(HOUR, { laneId: 'new', assignee: null, owner: 'child' }), other], busy)).eql(['idle', undefined]);
  });

  it('should count a task from the end of its ferret’s last turn, within the day', () => {
    const rested = (hours: number) => [liveSession('child', { lastActivityAt: ago(hours * HOUR) })];
    should(read([task(20 * HOUR)], rested(1))[0]).equal('idle');
    should(read([task(20 * HOUR)], rested(3))[0]).equal('stale');
    should(read([task(25 * HOUR)], rested(1))[0]).equal('stale');
  });

  it('should say no reason of a task at work, and none of a finished one', () => {
    const at = [liveSession('child', { status: 'working', focusCard: { id: 'F1' } })];
    should(read([task(5 * HOUR, pull())], at)).eql(['active', undefined]);
    should(read([task(5 * HOUR, { ...pull(), dropped: { reason: 'no', at: ago(HOUR) } })])).eql(['idle', undefined]);
  });
});
