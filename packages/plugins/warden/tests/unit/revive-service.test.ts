import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenAction, type WardenConfig } from '../../daemon/lib/protocol.ts';
import should from 'should';
import {
  EMPTY_REVIVE_STATE,
  REVIVE_TMUX_WAIT_TRIES,
  type ReviveEvent,
  type ReviveState,
  WARDEN_LABEL,
  type WardenFocusTask,
  type WardenResumeOutcome,
  type WardenReviveNotice,
  WardenReviveService,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { lanes, PROJECT } from '../support/board.ts';
import { taskView } from './board-fixtures.ts';

const NOW = Date.parse('2026-10-30T12:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

const config = (revive: Partial<WardenConfig['revive']> = {}, enabled = true): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  enabled,
  revive: { ...DEFAULT_WARDEN_CONFIG.revive, ...revive },
});

const view = (
  id: string,
  overrides: {
    status?: string;
    agent?: string;
    finishedAt?: string | null;
    mode?: 'auto' | 'interactive';
    parent?: string;
    label?: string;
    wardenLineage?: boolean;
    credentialRevoked?: boolean;
  } = {},
): WardenSessionView =>
  ({
    config: {
      id,
      mode: overrides.mode ?? 'auto',
      ...(overrides.agent === undefined ? {} : { agent: overrides.agent }),
      ...(overrides.parent === undefined ? {} : { parent: overrides.parent }),
      ...(overrides.label === undefined ? {} : { label: overrides.label }),
      ...(overrides.wardenLineage === undefined ? {} : { wardenLineage: overrides.wardenLineage }),
      ...(overrides.credentialRevoked === undefined ? {} : { credentialRevoked: overrides.credentialRevoked }),
    },
    state: {
      status: overrides.status ?? 'failed',
      ...(overrides.finishedAt === null ? {} : { finishedAt: overrides.finishedAt ?? ago(60) }),
    },
    hasLiveMonitor: false,
  }) as WardenSessionView;

const gone = (time = ago(60)): ReviveEvent => ({
  type: 'session.exited',
  time,
  data: { status: 'failed', pane: 'gone', exitCode: null },
});

interface Harness {
  readonly service: WardenReviveService;
  readonly resumed: { id: string; message: string }[];
  readonly moved: { id: string; from: string }[];
  readonly emitted: { id: string; type: string; data: unknown }[];
  readonly journal: { type: string; data: unknown }[];
  readonly notices: WardenReviveNotice[];
  readonly sleeps: number[];
  readonly persisted: { revive: ReviveState; actions: readonly WardenAction[] }[];
  readonly persist: (revive: ReviveState, actions: readonly WardenAction[]) => Promise<void>;
  readonly tmuxProbes: () => number;
}

const harness = (
  events: Record<string, readonly ReviveEvent[]>,
  options: {
    resume?: (id: string) => WardenResumeOutcome;
    tmux?: (probe: number) => boolean;
    focusCard?: (id: string) => Promise<WardenFocusTask | undefined>;
    /** Absent: the service has no mover. Present: what asking for another login answers. */
    moveLogin?: (id: string, from: string) => { agent: string } | Error;
  } = {},
): Harness => {
  const resumed: { id: string; message: string }[] = [];
  const moved: { id: string; from: string }[] = [];
  const emitted: { id: string; type: string; data: unknown }[] = [];
  const journal: { type: string; data: unknown }[] = [];
  const notices: WardenReviveNotice[] = [];
  const sleeps: number[] = [];
  const persisted: { revive: ReviveState; actions: readonly WardenAction[] }[] = [];
  let probes = 0;
  const service = new WardenReviveService({
    events: {
      read: async id => events[id] ?? [],
      emit: async (id, type, data) => {
        emitted.push({ id, type, data });
      },
    },
    resume: async (id, message) => {
      resumed.push({ id, message });
      return options.resume?.(id) ?? { ok: true };
    },
    tmuxReady: async () => options.tmux?.(++probes) ?? true,
    autoResume: async () => true,
    sleep: async ms => {
      sleeps.push(ms);
    },
    notifyOwner: async notice => {
      notices.push(notice);
    },
    journal: { record: (type, data) => journal.push({ type, data }) },
    ...(options.focusCard === undefined ? {} : { focusCard: options.focusCard }),
    ...(options.moveLogin === undefined
      ? {}
      : {
          moveLogin: async (id: string, from: string) => {
            moved.push({ id, from });
            const answer = options.moveLogin?.(id, from) ?? new Error('no mover');
            if (answer instanceof Error) throw answer;
            return answer;
          },
        }),
  });
  return {
    service,
    resumed,
    moved,
    emitted,
    journal,
    notices,
    sleeps,
    persisted,
    persist: async (revive, actions) => {
      persisted.push({ revive, actions });
    },
    tmuxProbes: () => probes,
  };
};

const run = (h: Harness, fleet: readonly WardenSessionView[], revive?: ReviveState, cfg: WardenConfig = config()) =>
  h.service.run({ fleet, config: cfg, revive, nowMs: NOW }, h.persist);

describe('auto-revive of a session that died', () => {
  it('should start an auto session again, telling it why and to continue, and record the revive', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    const result = await run(h, [view('a')]);

    // Assert
    should(h.resumed).have.length(1);
    should(h.resumed[0]?.message).startWith(
      'Ferretry started your terminal again: it ended because its terminal disappeared at ',
    );
    should(h.resumed[0]?.message).containEql('Re-read your last turn, then continue');
    should([...result.revived]).deepEqual(['a']);
    should(result.revive.sessions.a).containEql({ attempts: 1, crashRevives: 0 });
    should(h.emitted.map(entry => entry.type)).deepEqual(['warden.revive_planned', 'warden.revived']);
    should(h.emitted[0]?.data).deepEqual({ cause: 'terminal_gone', wave: 1, crash: 1 });
    should(h.emitted[1]?.data).deepEqual({ cause: 'terminal_gone', attempt: 1 });
    should(h.journal.map(entry => entry.type)).deepEqual(['fleet.warden_revived']);
    should(result.actions).have.length(1);
    should(result.actions[0]).containEql({
      sessionId: 'a',
      action: 'revive',
      outcome: 'done',
      by: 'warden',
      actor: 'auto',
    });
    should(result.actions[0]?.detail).containEql('re-read its last turn');
  });

  it('should give an interactive session the notice and no instruction', async () => {
    // Arrange
    const h = harness({ p: [gone()] });

    // Act
    const result = await run(h, [view('p', { mode: 'interactive' })]);

    // Assert
    should(h.resumed[0]?.message).not.containEql('Re-read');
    should(result.actions[0]?.detail).containEql('Told it so, nothing more');
  });

  it('should count a crash of the agent toward its one allowed revive', async () => {
    // Arrange
    const h = harness({ a: [{ type: 'session.exited', time: ago(60), data: { status: 'failed', exitCode: 2 } }] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(7200), attempts: 1, crashRevives: 0 } },
    };

    // Act
    const result = await run(h, [view('a')], previous);

    // Assert
    should(result.revive.sessions.a).containEql({ attempts: 2, crashRevives: 1 });
    should(h.resumed[0]?.message).containEql('the agent crashed (exit 2)');
  });

  it('should do nothing at all while auto-revive or the Warden is off, or the Warden may not resume alone', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    const off = await run(h, [view('a')], undefined, config({ enabled: false }));
    const wardenOff = await run(h, [view('a')], undefined, config({}, false));
    const resumeNotAlone = await run(h, [view('a')], undefined, {
      ...config(),
      mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: false },
    });

    // Assert
    should(h.resumed).deepEqual([]);
    should(off.revive).equal(EMPTY_REVIVE_STATE);
    should(wardenOff.actions).deepEqual([]);
    should(resumeNotAlone.actions).deepEqual([]);
    should(h.persisted).deepEqual([]);
  });

  it('should leave alone investigators, live sessions, and deaths with no finish time or long past', async () => {
    // Arrange
    const h = harness({ w: [gone()], l: [gone()], r: [gone()], n: [gone()], o: [gone()] });
    const fleet = [
      view('w', { label: WARDEN_LABEL }),
      view('l', { wardenLineage: true }),
      view('r', { status: 'running' }),
      view('n', { finishedAt: null }),
      view('o', { finishedAt: ago(40 * 60) }),
    ];

    // Act
    const result = await run(h, fleet);

    // Assert
    should(h.resumed).deepEqual([]);
    should(result.actions).deepEqual([]);
    should(h.persisted).have.length(1);
  });

  it('should never revive a ferret a person cut off, even after it crashed itself', async () => {
    // Arrange — revoked, then it ended its own harness abnormally: exactly what a revive would otherwise undo.
    const h = harness({ c: [gone()], a: [gone()] });
    const fleet = [view('c', { credentialRevoked: true }), view('a')];

    // Act
    await run(h, fleet);

    // Assert — only the one nobody cut off comes back.
    should(h.resumed.map(entry => entry.id)).deepEqual(['a']);
  });

  it('should journal a stopped session once, and never revive it', async () => {
    // Arrange
    const h = harness({ a: [gone(), { type: 'session.stopped', time: ago(30), data: {} }] });
    const first = await run(h, [view('a')]);

    // Act
    await run(h, [view('a')], first.revive);

    // Assert
    should(h.resumed).deepEqual([]);
    should(h.emitted).deepEqual([{ id: 'a', type: 'warden.revive_refused', data: { why: 'stopped' } }]);
    should(h.journal.map(entry => entry.type)).deepEqual(['fleet.warden_revive_refused']);
  });

  it('should list a revive the resume service refused as failed, and never retry it', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { resume: () => ({ ok: false, reason: 'guard_failed' }) });
    const first = await run(h, [view('a')]);

    // Act
    const second = await run(h, [view('a')], first.revive);

    // Assert
    should(first.actions[0]).containEql({ outcome: 'failed' });
    should(first.actions[0]?.detail).containEql('guard_failed');
    should(first.revived.size).equal(0);
    should(h.emitted.map(entry => entry.data)).containEql({ why: 'refused:guard_failed' });
    should(h.resumed).have.length(1);
    should(second.actions).deepEqual([]);
    should(first.revive.sessions).deepEqual({});
  });

  it('should leave a ferret waiting out its backoff alone: nothing recorded, nothing journalled, not revived', async () => {
    // Arrange: revived 5 minutes ago, dead again 5 s ago: its second wait is 20 s.
    const h = harness({ a: [gone(ago(5))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(300), attempts: 1, crashRevives: 0 } },
    };

    // Act
    const early = await run(h, [view('a', { finishedAt: ago(5) })], previous);
    const later = await h.service.run(
      { fleet: [view('a', { finishedAt: ago(5) })], config: config(), revive: early.revive, nowMs: NOW + 16_000 },
      h.persist,
    );

    // Assert: not revived, not refused, no death burned; the next sweep after the wait revives it once.
    should(early.actions).deepEqual([]);
    should(early.revive.refused).deepEqual({});
    should(h.emitted.filter(entry => entry.type === 'warden.revive_refused')).deepEqual([]);
    should(later.revived.has('a')).equal(true);
    should(h.resumed.map(entry => entry.id)).deepEqual(['a']);
  });

  describe('the third death in a row on one login', () => {
    const third = (): ReviveState => ({
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(120), attempts: 2, crashRevives: 0, login: 'work', recent: [ago(360), ago(120)] },
      },
    });

    it('should ask for another login and not start it on the one it keeps dying on', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => ({ agent: 'home' }) });

      // Act
      const result = await run(h, [view('a', { agent: 'work' })], third());

      // Assert
      should(h.moved).deepEqual([{ id: 'a', from: 'work' }]);
      should(h.resumed).deepEqual([]);
      should(result.revived.has('a')).equal(false);
      should(result.actions.map(action => [action.action, action.outcome])).deepEqual([['revive', 'held']]);
      should(result.actions[0]?.detail).containEql(
        'it died 3 times in a row on work, so moving it to home was proposed to you',
      );
      should(Object.keys(result.revive.refused)).have.length(1);
      should(h.emitted.map(entry => entry.type)).deepEqual(['warden.revive_planned', 'warden.revive_move_proposed']);
      should(h.journal.map(entry => entry.type)).containEql('fleet.warden_revive_move_proposed');
    });

    it('should not ask again for the same death on the next sweep', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => ({ agent: 'home' }) });

      // Act
      const first = await run(h, [view('a', { agent: 'work' })], third());
      await run(h, [view('a', { agent: 'work' })], first.revive);

      // Assert
      should(h.moved).have.length(1);
      should(h.resumed).deepEqual([]);
    });

    it('should revive it where it was, journalling why, when no other login can take it', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => new Error('no login could take it') });

      // Act
      const result = await run(h, [view('a', { agent: 'work' })], third());

      // Assert
      should(result.revived.has('a')).equal(true);
      should(h.resumed.map(entry => entry.id)).deepEqual(['a']);
      should(h.journal.find(entry => entry.type === 'fleet.warden_revive_move_refused')?.data).containEql({
        sessionId: 'a',
        from: 'work',
        message: 'no login could take it',
      });
      should(result.revive.sessions.a?.login).equal('work');
    });

    it('should journal a refusal that is not an Error as its text', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => ({ agent: 'x' }) });
      const service = new WardenReviveService({
        events: { read: async () => [gone()], emit: async () => undefined },
        resume: async () => ({ ok: true }),
        tmuxReady: async () => true,
        autoResume: async () => true,
        sleep: async () => undefined,
        notifyOwner: async () => undefined,
        moveLogin: async () => Promise.reject('the mover is down'),
        journal: { record: (type, data) => h.journal.push({ type, data }) },
      });

      // Act
      await service.run(
        { fleet: [view('a', { agent: 'work' })], config: config(), revive: third(), nowMs: NOW },
        h.persist,
      );

      // Assert
      should(h.journal.find(entry => entry.type === 'fleet.warden_revive_move_refused')?.data).containEql({
        message: 'the mover is down',
      });
    });

    it('should revive it where it was when the service has no mover', async () => {
      // Arrange
      const h = harness({ a: [gone()] });

      // Act
      const result = await run(h, [view('a', { agent: 'work' })], third());

      // Assert
      should(result.revived.has('a')).equal(true);
      should(h.moved).deepEqual([]);
    });
  });

  it('should forget sessions that are gone and explanations older than a day', async () => {
    // Arrange
    const h = harness({});
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        gone: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        kept: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
      refused: { 'x@y': ago(3 * 24 * 3600), 'z@w': ago(60) },
    };

    // Act
    const result = await run(h, [view('kept', { status: 'running' })], previous);

    // Assert
    should(Object.keys(result.revive.sessions)).deepEqual(['kept']);
    should(Object.keys(result.revive.refused)).deepEqual(['z@w']);
  });
});

describe('a fleet-wide death', () => {
  const cascade = (): { events: Record<string, ReviveEvent[]>; fleet: WardenSessionView[] } => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    return {
      events: Object.fromEntries(ids.map((id, index) => [id, [gone(ago(60 - index))]])),
      fleet: ids.map(id => view(id)),
    };
  };

  it('should wait for tmux, then revive in waves of three ten seconds apart, saying several terminals ended together', async () => {
    // Arrange
    const { events, fleet } = cascade();
    const h = harness(events, { tmux: probe => probe >= 3 });

    // Act
    const result = await run(h, fleet);

    // Assert
    should(h.tmuxProbes()).equal(3);
    should(h.sleeps).deepEqual([5000, 5000, 10_000]);
    should(h.resumed.map(entry => entry.id)).deepEqual(['a', 'b', 'c', 'd', 'e']);
    should(h.resumed[0]?.message).containEql('several terminals ended together');
    should(h.persisted.map(entry => entry.actions.length)).deepEqual([3, 2]);
    should(result.actions).have.length(5);
    should(result.revive.batches.map(batch => batch.ids)).deepEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
  });

  it('should defer, spending no cooldown, when tmux never answers', async () => {
    // Arrange
    const { events, fleet } = cascade();
    const h = harness(events, { tmux: () => false });

    // Act
    const result = await run(h, fleet);

    // Assert
    should(h.tmuxProbes()).equal(REVIVE_TMUX_WAIT_TRIES);
    should(h.resumed).deepEqual([]);
    should(result.revive.sessions).deepEqual({});
    should(result.actions).deepEqual([]);
    should(h.journal.map(entry => entry.type)).deepEqual(['fleet.warden_revive_deferred']);
    should(h.persisted).have.length(1);
  });
});

describe('the circuit breaker', () => {
  const dyingAgain = (): { events: Record<string, ReviveEvent[]>; previous: ReviveState } => ({
    events: { a: [gone(ago(20))], b: [gone(ago(20))] },
    previous: {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
    },
  });

  it('should leave one ferret that died again quickly to its backoff, with the breaker shut', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(20))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 } },
    };

    // Act
    const result = await run(h, [view('a', { finishedAt: ago(20) })], previous);

    // Assert
    should(result.revive.breaker).be.undefined();
    should(h.notices).deepEqual([]);
  });

  it('should open on two quick second deaths, tell the owner once and revive nothing', async () => {
    // Arrange
    const { events, previous } = dyingAgain();
    const h = harness(events);
    const fleet = [view('a', { finishedAt: ago(20) }), view('b', { finishedAt: ago(20) })];

    // Act
    const first = await run(h, fleet, previous);
    const second = await run(h, fleet, first.revive);

    // Assert
    should(h.resumed).deepEqual([]);
    should(h.notices).have.length(1);
    should(h.notices[0]?.sessionId).equal('a');
    should(h.notices[0]?.title).equal('Auto-revive paused');
    should(first.revive.breaker?.why).containEql('2 sessions died again within 2 minutes');
    should(h.journal.map(entry => entry.type)).containEql('fleet.warden_revive_breaker_opened');
    should(h.emitted).deepEqual([
      { id: 'a', type: 'warden.revive_refused', data: { why: 'breaker_open' } },
      { id: 'b', type: 'warden.revive_refused', data: { why: 'breaker_open' } },
    ]);
    should(second.revive.breaker).not.be.undefined();
  });

  it('should close once its pause has passed, and journal that', async () => {
    // Arrange
    const h = harness({});
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      breaker: { openedAt: ago(7200), until: ago(60), why: 'x' },
    };

    // Act
    const result = await run(h, [], previous);

    // Assert
    should(result.revive.breaker).be.undefined();
    should(h.journal.map(entry => entry.type)).deepEqual(['fleet.warden_revive_breaker_closed']);
  });

  it('should not notify when nothing but the breaker state moved', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(20))], b: [gone(ago(20))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
      batches: [{ at: ago(100), ids: ['a', 'b'] }],
    };

    // Act
    const result = await run(h, [view('a'), view('b')], previous);

    // Assert
    should(result.revive.breaker).not.be.undefined();
    should(h.notices).have.length(1);
  });
});

describe('the card a revived ferret carries on', () => {
  const task: WardenFocusTask = { task: taskView({ title: 'Ship the thing' }), laneSet: lanes(PROJECT) };

  it('should hand an auto ferret its focus card with the notice', async () => {
    // Arrange
    const asked: string[] = [];
    const h = harness(
      { a: [gone()] },
      {
        focusCard: async id => {
          asked.push(id);
          return task;
        },
      },
    );

    // Act
    await run(h, [view('a')]);

    // Assert
    should(asked).eql(['a']);
    should(h.resumed[0]?.message).containEql(
      'continue from where you stopped, on the task below.\n\nYour task: &F1 — Ship the thing',
    );
  });

  it('should never put a card into an interactive ferret’s terminal, nor look one up', async () => {
    // Arrange
    const asked: string[] = [];
    const h = harness(
      { p: [gone()] },
      {
        focusCard: async id => {
          asked.push(id);
          return task;
        },
      },
    );

    // Act
    await run(h, [view('p', { mode: 'interactive' })]);

    // Assert
    should(asked).be.empty();
    should(h.resumed[0]?.message).not.containEql('Your task');
  });

  it('should revive with the plain notice when the card cannot be read', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { focusCard: async () => await Promise.reject(new Error('board unreadable')) });

    // Act
    const result = await run(h, [view('a')]);

    // Assert
    should([...result.revived]).eql(['a']);
    should(h.resumed[0]?.message).endWith('Re-read your last turn, then continue from where you stopped.');
  });
});
