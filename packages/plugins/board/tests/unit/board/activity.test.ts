import { describe, it } from 'bun:test';
import type { Task, TaskEvent, PrLink } from '../../../contract/index.ts';
import should from 'should';
import {
  ACTIVE_WINDOW_MS,
  type ActivityInputs,
  BoardIndex,
  type TaskAsks,
  taskStaleAfterMs,
  deriveActivities,
  isWorking,
  LivenessActivityDeriver,
  nearestLiveLead,
  presenceOf,
  type FerretRoster,
  strongSignalAt,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeSessions, liveSession, MACHINE, NOW, rosterOf } from './support.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../work/fixtures.ts';

const NOW_MS = Date.parse(NOW);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();

const created = (at: string, ferret = 'lead'): TaskEvent => ({
  seq: 1,
  at,
  actor: { kind: 'ferret', name: ferret, ferret },
  type: 'created',
  laneId: 'new',
});

/** A task created (and last touched) `age` ago. */
const aged = (age: number, overrides: Partial<Task> = {}): Task =>
  boardTask({ createdAt: ago(age), history: [created(ago(age))], ...overrides });

const inputsFor = (tasks: readonly Task[], asks: ReadonlyMap<string, TaskAsks> = new Map()): ActivityInputs => ({
  cards: tasks,
  index: new BoardIndex(tasks, MACHINE),
  asks,
});

const everyoneIdle = rosterOf(['lead', 'child', 'grandchild'].map(id => liveSession(id)));

const derive = (tasks: readonly Task[], roster: FerretRoster = everyoneIdle, asks?: ReadonlyMap<string, TaskAsks>) =>
  deriveActivities(inputsFor(tasks, asks), roster, NOW_MS);

const merged = (mergedAt: string): PrLink => ({
  url: 'https://github.com/kirinnee/ferretry/pull/930',
  number: 930,
  repo: 'kirinnee/ferretry',
  state: 'merged',
  draft: false,
  checks: 'passing',
  mergedAt,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: mergedAt,
});

describe('session presence and work', () => {
  it('should read a session as dead when it is gone or finished, unknown when unreadable, else alive', () => {
    // Arrange
    const roster = rosterOf([liveSession('lead'), liveSession('done', { status: 'stopped' })], ['damaged']);

    // Assert
    should(presenceOf(roster, 'lead')).equal('alive');
    should(presenceOf(roster, 'done')).equal('dead');
    should(presenceOf(roster, 'pruned')).equal('dead');
    should(presenceOf(roster, 'damaged')).equal('unknown');
  });

  it('should call a session working while it thinks, runs a tool or works its turn, and never once finished', () => {
    // Assert
    should(isWorking(liveSession('a', { status: 'working' }))).be.true();
    should(isWorking(liveSession('a', { status: 'working' }))).be.true();
    should(isWorking(liveSession('a', { turnState: 'working' }))).be.true();
    should(isWorking(liveSession('a', { subprocessSince: ago(MINUTE) }))).be.true();
    should(isWorking(liveSession('a'))).be.false();
    should(isWorking(liveSession('a', { status: 'stopped', turnState: 'working' }))).be.false();
  });

  it('should take the latest strong signal, skipping what does not parse', () => {
    // Arrange
    const session = liveSession('a', {
      lastActivityAt: ago(HOUR),
      lastTranscriptAt: ago(3 * MINUTE),
      lastTokenAdvanceAt: 'not an instant',
      lastSubprocessAt: ago(2 * HOUR),
      subprocessSince: ago(DAY),
    });

    // Assert
    should(strongSignalAt(session)).equal(ago(3 * MINUTE));
    should(strongSignalAt(liveSession('b'))).be.undefined();
  });
});

describe('stale thresholds', () => {
  const at = (stage: NonNullable<Task['work']>['stage'], overrides: Partial<Task> = {}) =>
    taskStaleAfterMs(boardTask({ work: { kind: 'make', stage }, ...overrides }));

  it('should read a task threshold from the category of its lane, and never stale a verify or closed one', () => {
    should(at('triage')).equal(3 * DAY);
    should(at('work', { assignee: 'child' })).equal(2 * HOUR);
    should(at('built')).equal(3 * DAY);
    should(at('proven')).be.null();
    should(at('done')).be.null();
  });
});

describe('a task that is triaged and that nobody has begun', () => {
  const OWED = { kind: 'make', stage: 'spec', triage: triage() } as const;
  const owed = (age: number, over: Partial<Task> = {}) => aged(age, { id: 'F1', assignee: null, work: OWED, ...over });
  const activityOf = (task: Task, roster?: FerretRoster) => derive([task], roster).get('F1')?.activity;

  it('should rest as long as one in Triage; with a ferret on it, or its plan written, as long as one in Spec', () => {
    should(taskStaleAfterMs(owed(0))).equal(3 * DAY);
    should(taskStaleAfterMs(owed(0, { assignee: 'child' }))).equal(2 * HOUR);
    should(taskStaleAfterMs(owed(0, { work: { ...OWED, spec: APPROVED_SPEC } }))).equal(2 * HOUR);
    should(activityOf(owed(3 * HOUR))).equal('idle');
    should(activityOf(owed(3 * DAY + HOUR))).equal('stale');
    should(activityOf(owed(3 * HOUR, { assignee: 'child' }))).equal('stale');
  });

  it('should not be orphaned when its lead has ended, and be when the ferret on it has', () => {
    const nobody = rosterOf([]);
    should(activityOf(owed(HOUR), nobody)).equal('idle');
    should(activityOf(owed(HOUR, { assignee: 'child' }), nobody)).equal('orphaned');
  });

  it('should not hide that the ferret of the task above it has ended', () => {
    const above = aged(HOUR, { id: 'F9', owner: 'gone', assignee: 'gone', laneId: 'doing' });
    const under = (over: Partial<Task> = {}) =>
      derive([above, owed(HOUR, { parent: { id: 'F9' }, ...over })]).get('F9')?.activity;
    should(under()).equal('orphaned');
    should(under({ assignee: 'child' })).equal('idle');
  });
});

describe('last touched', () => {
  it('should attribute a session only to its focus card, never to every card it owns', () => {
    // Arrange
    const tasks = [aged(DAY, { id: 'F1' }), aged(DAY, { id: 'F2' })];
    const roster = rosterOf([liveSession('lead', { focusCard: { id: 'F2' }, lastTranscriptAt: ago(MINUTE) })]);

    // Act
    const activity = derive(tasks, roster);

    // Assert
    should(activity.get('F1')).eql({ lastTouchedAt: ago(DAY), touchedBy: 'lead', activity: 'idle' });
    should(activity.get('F2')).eql({ lastTouchedAt: ago(MINUTE), touchedBy: 'lead', activity: 'active' });
  });

  it('should ignore a focus on another machine and a session with no signals', () => {
    // Arrange
    const tasks = [aged(HOUR, { id: 'F1' })];
    const roster = rosterOf([
      liveSession('child', { focusCard: { id: 'F1', machineId: 'mac' }, lastTranscriptAt: ago(MINUTE) }),
      liveSession('lead', { focusCard: { id: 'F1' } }),
    ]);

    // Act
    const activity = derive(tasks, roster);

    // Assert
    should(activity.get('F1')).eql({ lastTouchedAt: ago(HOUR), touchedBy: 'lead', activity: 'idle' });
  });

  it('should count every history event, a daemon one by nobody, and a PR merge', () => {
    // Arrange
    const noted = aged(DAY, {
      id: 'F1',
      history: [created(ago(DAY)), { seq: 2, at: ago(HOUR), actor: { kind: 'daemon' }, type: 'note', text: 'polled' }],
    });
    const shipped = aged(DAY, {
      id: 'F2',
      links: { prs: [merged(ago(MINUTE * 30))], branch: null, commits: [], docs: [] },
    });
    const unmerged = aged(DAY, {
      id: 'F3',
      links: {
        prs: [{ ...merged(ago(MINUTE)), state: 'open', mergedAt: null, mergeSha: null }],
        branch: null,
        commits: [],
        docs: [],
      },
    });

    // Act
    const activity = derive([noted, shipped, unmerged]);

    // Assert
    should(activity.get('F1')).match({ lastTouchedAt: ago(HOUR), touchedBy: null });
    should(activity.get('F2')).match({ lastTouchedAt: ago(MINUTE * 30), touchedBy: null });
    should(activity.get('F3')).match({ lastTouchedAt: ago(DAY), touchedBy: 'lead' });
  });

  it('should roll every live descendant up into the parent, but no dropped one', () => {
    // Arrange
    const parent = aged(DAY, { id: 'F1' });
    const child = aged(DAY, { id: 'F2', parent: { id: 'F1' }, assignee: 'child' });
    const grandchild = aged(DAY, { id: 'F3', parent: { id: 'F2' }, assignee: 'grandchild' });
    const dropped = aged(MINUTE, {
      id: 'F4',
      parent: { id: 'F1' },
      dropped: { reason: 'superseded', at: ago(MINUTE) },
    });
    const roster = rosterOf([
      liveSession('lead'),
      liveSession('child'),
      liveSession('grandchild', { focusCard: { id: 'F3' }, lastTokenAdvanceAt: ago(10 * MINUTE) }),
    ]);

    // Act
    const activity = derive([parent, child, grandchild, dropped], roster);

    // Assert
    should(activity.get('F1')).eql({ lastTouchedAt: ago(10 * MINUTE), touchedBy: 'grandchild', activity: 'idle' });
    should(activity.get('F2')).match({ lastTouchedAt: ago(10 * MINUTE), touchedBy: 'grandchild' });
  });

  it('should make the parent active while any descendant works', () => {
    // Arrange
    const parent = aged(DAY, { id: 'F1', laneId: 'doing' });
    const child = aged(DAY, { id: 'F2', parent: { id: 'F1' }, assignee: 'child' });
    const roster = rosterOf([
      liveSession('lead'),
      liveSession('child', { focusCard: { id: 'F2' }, status: 'working' }),
    ]);

    // Act
    const activity = derive([parent, child], roster);

    // Assert
    should(activity.get('F1')?.activity).equal('active');
    should(activity.get('F2')?.activity).equal('active');
  });

  it('should walk a loop in parent once and still answer for every card', () => {
    // Arrange
    const one = aged(HOUR, { id: 'F1', parent: { id: 'F2' } });
    const two = aged(2 * HOUR, { id: 'F2', parent: { id: 'F1' } });

    // Act
    const activity = derive([one, two]);

    // Assert
    should(activity.get('F1')?.lastTouchedAt).equal(ago(HOUR));
    should(activity.get('F2')?.lastTouchedAt).equal(ago(HOUR));
  });
});

describe('two sessions on one card', () => {
  it('should be touched by whichever of them signalled last', () => {
    // Arrange
    const roster = rosterOf([
      liveSession('lead', { focusCard: { id: 'F1' }, lastTranscriptAt: ago(HOUR) }),
      liveSession('child', { focusCard: { id: 'F1' }, lastTranscriptAt: ago(30 * MINUTE) }),
    ]);

    // Act
    const activity = derive([aged(DAY)], roster);

    // Assert
    should(activity.get('F1')).match({ lastTouchedAt: ago(30 * MINUTE), touchedBy: 'child' });
  });
});

describe('the activity state', () => {
  it('should be active within two minutes of a strong signal, and idle after', () => {
    // Arrange
    const tasks = [
      aged(HOUR, { id: 'F1', laneId: 'doing', assignee: 'lead' }),
      aged(HOUR, { id: 'F2', laneId: 'doing', assignee: 'child' }),
    ];
    const roster = rosterOf([
      liveSession('lead', { focusCard: { id: 'F1' }, lastTranscriptAt: ago(ACTIVE_WINDOW_MS) }),
      liveSession('child', { focusCard: { id: 'F2' }, lastTranscriptAt: ago(ACTIVE_WINDOW_MS + 1) }),
    ]);

    // Act
    const activity = derive(tasks, roster);

    // Assert
    should(activity.get('F1')?.activity).equal('active');
    should(activity.get('F2')?.activity).equal('idle');
  });

  it('should be idle while it waits: for another task or on an open question for as long as that takes, on a block for a day', () => {
    // Arrange
    const ask = { ferret: 'lead', id: 'A9' };
    const tasks = [
      aged(23 * HOUR, {
        id: 'F1',
        laneId: 'doing',
        assignee: 'lead',
        blocked: { on: 'external', reason: 'vendor', since: ago(23 * HOUR) },
      }),
      aged(5 * DAY, { id: 'F2', dependsOn: [{ task: { id: 'F5' }, until: 'shipped' }] }),
      aged(5 * DAY, { id: 'F3' }),
      aged(5 * DAY, { id: 'F4' }),
      aged(HOUR, { id: 'F5' }),
      aged(25 * HOUR, {
        id: 'F6',
        laneId: 'doing',
        assignee: 'lead',
        blocked: { on: 'external', reason: 'vendor', since: ago(25 * HOUR) },
      }),
    ];
    const asks = new Map([
      ['F3', { open: [ask], asking: [ask] }],
      ['F4', { open: [ask], asking: [] }],
    ]);

    // Act
    const activity = derive(tasks, everyoneIdle, asks);

    // Assert
    should(['F1', 'F2', 'F3', 'F4'].map(id => activity.get(id)?.activity)).eql(['idle', 'idle', 'idle', 'idle']);
    should(activity.get('F6')?.activity).equal('stale');
  });

  it('should never call a task stale while a question about it is open: waiting for the owner, put off by them, or resting with a lead; once answered it can go stale again', () => {
    const ask = { ferret: 'lead', id: 'A9' };
    const tasks = ['F1', 'F2', 'F3', 'F4'].map(id => aged(5 * DAY, { id }));
    const asks = new Map([
      ['F1', { open: [ask], ownerWaits: true }],
      ['F2', { open: [ask], ownerWaits: false }],
      ['F3', { open: [], ownerWaits: false }],
    ]);
    const activity = derive(tasks, everyoneIdle, asks as never);
    should(['F1', 'F2', 'F3', 'F4'].map(id => activity.get(id)?.activity)).eql(['idle', 'idle', 'idle', 'stale']);
  });

  it("should go stale past its lane's threshold, never in verify, closed or dropped", () => {
    // Arrange
    const tasks = [
      aged(4 * DAY, { id: 'F1', laneId: 'new' }),
      aged(DAY, { id: 'F2', laneId: 'new' }),
      aged(3 * HOUR, { id: 'F3', laneId: 'doing', assignee: 'lead' }),
      aged(30 * DAY, { id: 'F4', laneId: 'proving' }),
      aged(30 * DAY, { id: 'F5', laneId: 'built' }),
      aged(30 * DAY, { id: 'F6', laneId: 'done' }),
      aged(30 * DAY, { id: 'F7', dropped: { reason: 'no', at: ago(DAY) } }),
      aged(4 * DAY, { id: 'F8', laneId: 'built' }),
    ];

    // Act
    const activity = derive(tasks);

    // Assert
    should(tasks.map(each => activity.get(each.id)?.activity)).eql([
      'stale',
      'idle',
      'stale',
      'idle',
      'stale',
      'idle',
      'idle',
      'stale',
    ]);
  });

  it('should read a snoozed task idle until its time has come, and stale after it like any other', () => {
    // Arrange
    const asleep = (id: string, nudgeAt: string, more: readonly object[] = []) =>
      aged(5 * DAY, {
        id,
        worldBlocks: [
          { kind: 'snoozed', on: null, freedBy: 'by-hand', since: ago(5 * DAY), note: 'the shop opens', nudgeAt },
          ...more,
        ],
      } as never);
    const key = { kind: 'access', on: null, freedBy: 'by-hand', since: ago(5 * DAY), note: 'a key' };

    // Act
    const activity = derive(
      [asleep('F1', ago(-60_000)), asleep('F2', ago(HOUR)), asleep('F3', ago(HOUR), [key])],
      everyoneIdle,
    );

    // Assert
    // The key alone holds it for a day after its last touch, and that is long over.
    should(['F1', 'F2', 'F3'].map(id => activity.get(id as never)?.activity)).eql(['idle', 'stale', 'stale']);
  });

  it('should read active before waiting', () => {
    // Arrange
    const tasks = [aged(HOUR, { blocked: { on: 'external', reason: 'vendor', since: NOW } })];
    const roster = rosterOf([liveSession('lead', { focusCard: { id: 'F1' }, status: 'working' })]);

    // Act
    const activity = derive(tasks, roster);

    // Assert
    should(activity.get('F1')?.activity).equal('active');
  });
});

describe('the liveness activity deriver', () => {
  it('should read the roster once per derivation and judge it at the clock', async () => {
    // Arrange
    const sessions = new FakeSessions(rosterOf([liveSession('lead')]));
    const deriver = new LivenessActivityDeriver({ sessions, clock: { now: () => NOW } });
    const tasks = [aged(4 * DAY, { id: 'F1' }), aged(HOUR, { id: 'F2' }), aged(HOUR, { id: 'F3' })];

    // Act
    const activity = await deriver.derive(inputsFor(tasks));

    // Assert
    should(sessions.reads).equal(1);
    should(activity.get('F1')?.activity).equal('stale');
    should(activity.get('F2')?.activity).equal('idle');
  });
});

/** Ferrets by name, running or ended, each under its lead. */
const alive = (id: string, lead?: string) => liveSession(id, lead === undefined ? {} : { lead });
const ended = (id: string, lead?: string) =>
  liveSession(id, { status: 'stopped', ...(lead === undefined ? {} : { lead }) });
/** `lead` (alive) > `child` (ended) > `grandchild` (ended). */
const chain = rosterOf([alive('lead'), ended('child', 'lead'), ended('grandchild', 'child')]);

describe('the live lead above an ended ferret', () => {
  it('should skip an ended lead and walk up to the lead above it', () => {
    should(nearestLiveLead(chain, 'grandchild')).equal('lead');
  });

  it('should be nobody when the lead above is missing, the chain loops or every one has ended', () => {
    const loop = rosterOf([ended('a', 'b'), ended('b', 'a')]);
    should(nearestLiveLead(loop, 'a')).be.null();
    should(nearestLiveLead(chain, 'lead')).be.null();
    should(nearestLiveLead(rosterOf([ended('lone')]), 'lone')).be.null();
  });

  it('should stop walking past the lineage depth cap', () => {
    // Arrange — ended ferrets one longer than any cap, with a live lead beyond them
    const sessions = Array.from({ length: 200 }, (_, depth) =>
      ended(`s${depth}`, depth === 199 ? 'live' : `s${depth + 1}`),
    );

    // Act / Assert
    should(nearestLiveLead(rosterOf([alive('live'), ...sessions]), 's0')).be.null();
  });
});
