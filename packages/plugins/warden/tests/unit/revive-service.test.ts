import type { BootRecoveryRow } from '../../contract/boot-recovery.ts';
import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenAction, type WardenConfig } from '../../daemon/lib/protocol.ts';
import should from 'should';
import { SAY_NOTHING } from '@ferretry/core-ferrets/contract';
import {
  EMPTY_REVIVE_STATE,
  REVIVE_TMUX_WAIT_TRIES,
  type ReviveEvent,
  type ReviveState,
  parseWardenRuntimeState,
  type RebootRead,
  type LeadRequest,
  WARDEN_LABEL,
  type WardenFocusTask,
  type WardenMoveAttempt,
  type WardenResumeOutcome,
  type WardenReviveNotice,
  WardenReviveService,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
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
  readonly setFleet: (fleet: readonly WardenSessionView[]) => void;
  readonly rows: Map<string, BootRecoveryRow>;
  readonly leads: LeadRequest[];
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
    moveLogin?: (id: string, from: string) => WardenMoveAttempt | Error;
    /** Absent: no "go on" step. Present: what the mover answers for a ferret that died on a login struck off. */
    goOn?: (
      id: string,
      nowMs: number,
    ) => { readonly kind: 'moved' | 'not_struck' } | { readonly kind: 'held'; readonly reason: string };
    /** Absent: no wait is counted. Present: whether the login the ferret died on is struck off right now. */
    loginStruck?: () => boolean;
    /** Absent: no login is struck. Present: whether the login the ferret stands on is struck off (automatic moves on or off). */
    loginBroken?: () => boolean;
    /** What the journal says from the SECOND read of a ferret's end on (the read right before the resume): a change after the plan. */
    afterPlan?: (id: string) => readonly ReviveEvent[];
    /** The machine's boot id now and each ferret's cause lines; a function that throws is a read that failed. */
    boot?: {
      now: () => string | undefined;
      causes: (id: string) => RebootRead | readonly { act: string; bootId: string }[];
    };
    /** Why a login holds spend, or `undefined`; a throw is a failed ask. */
    spendHeld?: (login: string) => string | undefined;
    ownerHold?: (id: string) => string | undefined;
    withoutGuard?: 'spend' | 'hold';
    cutCommand?: () => { program: string } | undefined;
    owed?: boolean;
    owedIds?: Set<string>;
    rows?: Map<string, BootRecoveryRow>;
    autoResume?: () => boolean | undefined;
    startsHeld?: () => boolean;
    /** Whether a question about where the ferret goes (the move card) stands open. */
    moveCardOpen?: (id: string) => boolean;
    /** Whether the ferret's turn was FINISHED when it ended: true, false, or unknown (undefined; a throw is unknown too). */
    endedBetweenTurns?: (id: string) => boolean | undefined;
    /** Whether the ferret had work of its own open: by default PROVED none; `'absent'` leaves the read out of the ports. */
    openWork?: ((id: string) => 'none' | 'open' | undefined) | 'absent';
  } = {},
): Harness => {
  const leads: LeadRequest[] = [];
  const resumed: { id: string; message: string }[] = [];
  const moved: { id: string; from: string }[] = [];
  const emitted: { id: string; type: string; data: unknown }[] = [];
  const journal: { type: string; data: unknown }[] = [];
  const notices: WardenReviveNotice[] = [];
  const sleeps: number[] = [];
  const persisted: { revive: ReviveState; actions: readonly WardenAction[] }[] = [];
  let probes = 0;
  const reads = new Map<string, number>();
  const owed =
    options.owedIds ?? new Set(options.boot !== undefined && options.owed !== false ? Object.keys(events) : []);
  const rows: Map<string, BootRecoveryRow> =
    options.rows ??
    new Map(
      [...owed].map(ferret => [
        ferret,
        { ferret, askedAt: ago(60), bootId: 'boot-2', token: ferret, phase: 'owed' as const },
      ]),
    );
  let currentFleet: readonly WardenSessionView[] = Object.keys(events).map(id => view(id, { agent: 'work' }));
  const service = new WardenReviveService({
    current: async id => currentFleet.find(view => view.config.id === id) ?? 'gone',
    startsHeld: options.startsHeld,
    ...(options.moveCardOpen === undefined
      ? {}
      : { moveCardOpen: async (id: string) => options.moveCardOpen?.(id) === true }),
    recovery: {
      owed: async () => [...rows.values()].filter(row => owed.has(row.ferret)),
      close: async row => {
        if (rows.get(row.ferret)?.token === row.token) {
          rows.delete(row.ferret);
          owed.delete(row.ferret);
        }
      },
      change: async (row, phase, word) => {
        if (rows.get(row.ferret)?.token !== row.token) return false;
        rows.set(row.ferret, { ...row, phase, ...(word === undefined ? {} : { word }) });
        return true;
      },
    },
    lead: async request => {
      leads.push(request);
      return 'pending';
    },
    events: {
      read: async id => {
        const count = (reads.get(id) ?? 0) + 1;
        reads.set(id, count);
        return count > 1 && options.afterPlan !== undefined ? options.afterPlan(id) : (events[id] ?? []);
      },
      emit: async (id, type, data) => {
        emitted.push({ id, type, data });
      },
    },
    resume: async (id, message) => {
      resumed.push({ id, message });
      return options.resume?.(id) ?? { ok: true };
    },
    tmuxReady: async () => options.tmux?.(++probes) ?? true,
    autoResume: async () => (options.autoResume === undefined ? true : options.autoResume()),
    sleep: async ms => {
      sleeps.push(ms);
    },
    notifyOwner: async notice => {
      notices.push(notice);
    },
    journal: { record: (type, data) => journal.push({ type, data }) },
    ...(options.focusCard === undefined ? {} : { focusCard: options.focusCard }),
    ...(options.boot === undefined
      ? {}
      : {
          boot: {
            bootId: async () => options.boot?.now(),
            causes: async (id: string) => {
              const read = options.boot?.causes(id) ?? [];
              return 'kind' in read ? read : { kind: 'read', causes: read };
            },
          },
        }),
    ...(options.withoutGuard === 'spend' ? {} : { spendHeld: async (login: string) => options.spendHeld?.(login) }),
    ...(options.withoutGuard === 'hold' ? {} : { ownerHold: async (id: string) => options.ownerHold?.(id) }),
    ...(options.cutCommand === undefined ? {} : { cutCommand: async () => options.cutCommand?.() }),
    ...(options.endedBetweenTurns === undefined
      ? {}
      : { endedBetweenTurns: async (id: string) => options.endedBetweenTurns?.(id) }),
    ...(typeof options.openWork === 'string'
      ? {}
      : {
          openWork: async (id: string) =>
            typeof options.openWork === 'function' ? options.openWork(id) : ('none' as const),
        }),
    ...(options.goOn === undefined
      ? {}
      : {
          goOn: async (seen: WardenSessionView, _config: WardenConfig, nowMs: number) =>
            options.goOn?.(seen.config.id, nowMs) as never,
        }),
    ...(options.loginStruck === undefined ? {} : { loginStruck: async () => options.loginStruck?.() === true }),
    ...(options.loginBroken === undefined ? {} : { loginBroken: async () => options.loginBroken?.() === true }),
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
    setFleet: fleet => {
      currentFleet = fleet;
    },
    rows,
    leads,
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

/** What the Warden's state file does to the record between two looks: written as JSON and read back by its own schema. */
const throughTheFile = (revive: ReviveState): ReviveState =>
  (parseWardenRuntimeState({ revive: JSON.parse(JSON.stringify(revive)) }) as { revive: ReviveState }).revive;

const run = (h: Harness, fleet: readonly WardenSessionView[], revive?: ReviveState, cfg: WardenConfig = config()) => {
  h.setFleet(fleet);
  return h.service.run({ fleet, config: cfg, revive, nowMs: NOW }, h.persist);
};

describe('auto-revive of a session that died', () => {
  it('should start nothing, propose nothing and tell of no death while the question where the ferret goes stands', async () => {
    // Arrange: it died after a move onto a login that fails; the card about where it goes is open
    const h = harness({ a: [gone()] }, { moveCardOpen: () => true });

    // Act
    const result = await run(h, [view('a')]);

    // Assert: no start, no second proposal, no notice; one held line
    should(h.resumed).have.length(0);
    should(h.moved).have.length(0);
    should(h.notices).have.length(0);
    should([...result.revived]).deepEqual([]);
    should(result.actions).have.length(1);
    should(result.actions[0]?.outcome).equal('held');
    should(result.actions[0]?.detail).containEql('a question about where it goes stands');
  });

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

  describe('a ferret whose turn was finished before it died comes back silently', () => {
    it('should type nothing into an auto ferret that was at rest, and say so in the action', async () => {
      const h = harness({ a: [gone()] }, { endedBetweenTurns: () => true });

      const result = await run(h, [view('a')]);

      should(h.resumed).deepEqual([{ id: 'a', message: SAY_NOTHING }]);
      should([...result.revived]).deepEqual(['a']);
      should(result.actions[0]?.detail).containEql('Its turn had finished');
    });

    it('should type nothing into an interactive ferret that was at rest either', async () => {
      const h = harness({ p: [gone()] }, { endedBetweenTurns: () => true });

      await run(h, [view('p', { mode: 'interactive' })]);

      should(h.resumed).deepEqual([{ id: 'p', message: SAY_NOTHING }]);
    });

    it("should keep today's text for one cut in the middle of its turn", async () => {
      const h = harness({ a: [gone()] }, { endedBetweenTurns: () => false });

      await run(h, [view('a')]);

      should(h.resumed[0]?.message).containEql('Re-read your last turn, then continue');
    });

    it("should keep today's text on any doubt: the state unknown, the read failing, or no such read", async () => {
      for (const options of [
        { endedBetweenTurns: () => undefined },
        {
          endedBetweenTurns: () => {
            throw new Error('unreadable');
          },
        },
        {},
      ]) {
        const h = harness({ a: [gone()] }, options);

        await run(h, [view('a')]);

        should(h.resumed[0]?.message).containEql('Re-read your last turn, then continue');
      }
    });

    it("should keep today's text for one at rest that still had its own work open (a background job, a helper, a timer)", async () => {
      const h = harness({ a: [gone()] }, { endedBetweenTurns: () => true, openWork: () => 'open' });

      const result = await run(h, [view('a')]);

      should(h.resumed[0]?.message).containEql('Re-read your last turn, then continue');
      should(result.actions[0]?.detail).not.containEql('nothing was typed');
    });

    it("should keep today's text when its open work cannot be told: unknown, the read failing, or no such read", async () => {
      for (const openWork of [
        () => undefined,
        () => {
          throw new Error('unreadable');
        },
        'absent' as const,
      ]) {
        const h = harness({ a: [gone()] }, { endedBetweenTurns: () => true, openWork });

        await run(h, [view('a')]);

        should(h.resumed[0]?.message).containEql('Re-read your last turn, then continue');
      }
    });

    it('should tell only the one of several that had work open, and leave the others silent', async () => {
      const h = harness(
        { a: [gone()], b: [gone()], c: [gone()] },
        { endedBetweenTurns: () => true, openWork: id => (id === 'b' ? 'open' : 'none') },
      );

      await run(h, [view('a'), view('b'), view('c')]);

      should(h.resumed.map(entry => entry.message === SAY_NOTHING)).deepEqual([true, false, true]);
    });

    it('should bring several at rest back and type into none of them', async () => {
      const h = harness({ a: [gone()], b: [gone()], c: [gone()] }, { endedBetweenTurns: () => true });

      await run(h, [view('a'), view('b'), view('c')]);

      should(h.resumed.map(entry => entry.message)).deepEqual([SAY_NOTHING, SAY_NOTHING, SAY_NOTHING]);
    });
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
      sessions: {
        a: { revivedAt: ago(300), attempts: 1, crashRevives: 0, streak: { times: [ago(300)] }, recent: [ago(300)] },
      },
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
        a: {
          revivedAt: ago(120),
          attempts: 2,
          crashRevives: 0,
          streak: { login: 'work', times: [ago(360), ago(120)] },
          recent: [ago(360), ago(120)],
        },
      },
    });
    const proposed = (): WardenMoveAttempt => ({ kind: 'proposed', agent: 'home' });

    it('should ask for another login and not start it on the one it keeps dying on', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: proposed });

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

    it('should tell only the lead of the death when the question is asked: the question is the owner\'s one line, with no "died" item and no "a stop needs you" beside it', async () => {
      // Arrange: the third death in a row; the move is proposed to the owner
      const h = harness({ a: [gone()] }, { moveLogin: proposed });

      // Act
      await run(h, [view('a', { agent: 'work' })], third());

      // Assert: the lead hears of it; nothing is left for the owner's list
      // BOTH flags: the teller writes an owner item for a ferret nobody leads unless it is told ownerFallback false AND leadOnly
      should(h.leads.map(lead => [lead.ownerFallback, lead.leadOnly])).deepEqual([[false, true]]);
    });

    it('should tell only the lead of the deaths of a ferret on a login that did not start, and the owner of the others as before', async () => {
      const broken = harness({ a: [gone()] }, { loginBroken: () => true });
      const fine = harness({ a: [gone()] }, { loginBroken: () => false });

      await run(broken, [view('a', { agent: 'work' })]);
      await run(fine, [view('a', { agent: 'work' })]);

      should(broken.leads.map(lead => [lead.ownerFallback, lead.leadOnly])).deepEqual([[false, true]]);
      should(fine.leads.map(lead => [lead.ownerFallback, lead.leadOnly])).deepEqual([[undefined, undefined]]);
    });

    it('should still tell the owner of the death when the question could not be asked', async () => {
      const h = harness({ a: [gone()] }, { moveLogin: () => ({ kind: 'held', reason: 'the logins are busy' }) });

      await run(h, [view('a', { agent: 'work' })], third());

      should(h.leads.map(lead => [lead.ownerFallback, lead.leadOnly])).deepEqual([[undefined, undefined]]);
    });

    describe('a ferret that died on a login the Warden struck off', () => {
      it('should be moved on by itself: not started there, no question, no notice of its death, the death not asked about again', async () => {
        // Arrange
        const h = harness({ a: [gone()] }, { goOn: () => ({ kind: 'moved' }), moveLogin: proposed });

        // Act
        const result = await run(h, [view('a', { agent: 'work' })], third());

        // Assert
        should(h.resumed).deepEqual([]);
        should(h.moved).deepEqual([]);
        should(h.leads).deepEqual([]);
        should(result.actions.map(action => [action.action, action.outcome])).deepEqual([['revive', 'done']]);
        should(result.actions[0]?.detail).containEql('moved on to another login instead');
        should(Object.keys(result.revive.refused)).have.length(1);
      });

      it('should NOT be started there while nothing moved it, say nothing of its own, and be asked about again on the next sweep', async () => {
        // Arrange
        const h = harness({ a: [gone()] }, { goOn: () => ({ kind: 'held', reason: 'no login could take it' }) });

        // Act
        const first = await run(h, [view('a', { agent: 'work' })]);

        // Assert
        should(h.resumed).deepEqual([]);
        should(h.leads).deepEqual([]);
        should(first.actions.map(action => action.outcome)).deepEqual(['held']);
        should(first.actions[0]?.detail).containEql('no login could take it');
        should(Object.keys(first.revive.refused).filter(key => !key.endsWith('#waits'))).have.length(0);
      });

      it('should plan the waiting ferret once, not at every look, and not count its wait for another login as its age', async () => {
        // Arrange: it died at NOW; the login stays struck off and nothing can take it for 50 minutes, then one can
        let free = false;
        const h = harness(
          { a: [gone(new Date(NOW).toISOString())] },
          {
            loginStruck: () => true,
            // its reason carries an age that is new at every look
            goOn: (_id, nowMs) =>
              free
                ? { kind: 'moved' }
                : {
                    kind: 'held',
                    reason: `no login could take it (last read ${String(Math.round((nowMs - NOW) / 60_000))} min ago)`,
                  },
          },
        );
        const fleet = [view('a', { agent: 'work', finishedAt: new Date(NOW).toISOString() })];
        const at = (minutes: number) => NOW + minutes * 60_000;
        const runAt = (minutes: number, revive?: ReviveState) => {
          h.setFleet(fleet);
          return h.service.run({ fleet, config: config({ windowMinutes: 15 }), revive, nowMs: at(minutes) }, h.persist);
        };

        // Act: one look every 10 minutes for 50 minutes (the window is 15), then a login is free
        let state: ReviveState | undefined;
        const outcomes: string[] = [];
        // a look every 4 minutes (a longer silence is counted as a gap, not as a wait for a login)
        for (const minutes of Array.from({ length: 13 }, (_, i) => 1 + i * 4)) {
          const result = await runAt(minutes, state);
          state = throughTheFile(result.revive);
          outcomes.push(result.actions.map(action => action.outcome).join(','));
        }
        free = true;
        const last = await runAt(53, state);

        // Assert: held every time (never 'too old'), moved on when a login could take it, planned ONCE
        // ONE line for the whole wait (its reason carries an age that is new at every look), never one at each look
        should(outcomes).deepEqual(['held', ...Array.from({ length: 12 }, () => '')]);
        should(last.actions.map(action => action.outcome)).deepEqual(['done']);
        should(h.emitted.filter(entry => entry.type === 'warden.revive_planned')).have.length(1);
        should(h.resumed).deepEqual([]);
      });

      it('should be started as ever once the login is free again, however long ago it died, and never be called too old for it', async () => {
        // Arrange: struck for 60 minutes (looked at every 10), then not struck any more
        let struck = true;
        const h = harness(
          { a: [gone(new Date(NOW).toISOString())] },
          {
            loginStruck: () => struck,
            goOn: () => (struck ? { kind: 'held', reason: 'no login could take it' } : { kind: 'not_struck' }),
          },
        );
        const fleet = [view('a', { agent: 'work', finishedAt: new Date(NOW).toISOString() })];
        let state: ReviveState | undefined;
        for (const minutes of Array.from({ length: 15 }, (_, i) => 1 + i * 4)) {
          h.setFleet(fleet);
          state = (
            await h.service.run(
              { fleet, config: config({ windowMinutes: 15 }), revive: state, nowMs: NOW + minutes * 60_000 },
              h.persist,
            )
          ).revive;
          state = throughTheFile(state as ReviveState);
        }
        struck = false;

        // Act
        h.setFleet(fleet);
        const after = await h.service.run(
          { fleet, config: config({ windowMinutes: 15 }), revive: state, nowMs: NOW + 61 * 60_000 },
          h.persist,
        );

        // Assert
        should(h.resumed).have.length(1);
        should([...after.revived]).deepEqual(['a']);
      });

      it('should still call it too old when the switch for moves is off (nothing waited for a login then)', async () => {
        // Arrange: the login is not counted as struck off (the mover says so when the switch is off)
        const h = harness(
          { a: [gone(new Date(NOW).toISOString())] },
          { loginStruck: () => false, goOn: () => ({ kind: 'not_struck' }) },
        );
        const fleet = [view('a', { agent: 'work', finishedAt: new Date(NOW).toISOString() })];
        let state: ReviveState | undefined;
        for (const minutes of [1, 10, 20]) {
          h.setFleet(fleet);
          state = (
            await h.service.run({ fleet, config: config(), revive: state, nowMs: NOW + minutes * 60_000 }, h.persist)
          ).revive;
          state = throughTheFile(state as ReviveState);
        }

        // Assert: an ordinary death of 20 minutes, past the window of 15: not started
        should(h.resumed.length).be.belowOrEqual(1);
        should(state?.held?.[`a@${new Date(NOW).toISOString()}`]?.struck).equal(undefined);
      });

      it('should be started again as ever once its login is free again (not struck off any more)', async () => {
        // Arrange
        const h = harness({ a: [gone()] }, { goOn: () => ({ kind: 'not_struck' }) });

        // Act
        const result = await run(h, [view('a', { agent: 'work' })]);

        // Assert
        should(h.resumed.map(entry => entry.id)).deepEqual(['a']);
        should(result.revived.has('a')).equal(true);
      });
    });

    it('should not ask again for the same death on the next sweep', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: proposed });

      // Act
      const first = await run(h, [view('a', { agent: 'work' })], third());
      await run(h, [view('a', { agent: 'work' })], first.revive);

      // Assert
      should(h.moved).have.length(1);
      should(h.resumed).deepEqual([]);
    });

    it('should revive it where it was, journalling why, ONLY when no other login can take it at all', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => ({ kind: 'none', reason: 'no login could take it' }) });

      // Act
      const result = await run(h, [view('a', { agent: 'work' })], third());

      // Assert
      should(result.revived.has('a')).equal(true);
      should(h.resumed.map(entry => entry.id)).deepEqual(['a']);
      should(h.journal.find(entry => entry.type === 'fleet.warden_revive_move_none')?.data).containEql({
        sessionId: 'a',
        from: 'work',
        message: 'no login could take it',
      });
      should(result.revive.sessions.a?.streak).containEql({ login: 'work' });
    });

    it('should NOT start it on that login when the proposal is held, and say so once', async () => {
      // Arrange: the owner holds the ferret, or an approval is already open, or whether one was asked could not be read.
      const h = harness(
        { a: [gone()] },
        { moveLogin: () => ({ kind: 'held', reason: 'not moved: you were already asked about moving it off work' }) },
      );

      // Act
      const first = await run(h, [view('a', { agent: 'work' })], third());
      await run(h, [view('a', { agent: 'work' })], first.revive);

      // Assert
      should(h.resumed).deepEqual([]);
      should(h.moved).have.length(1);
      should(first.revived.size).equal(0);
      should(first.actions.map(action => action.outcome)).deepEqual(['held']);
      should(first.actions[0]?.detail).containEql(
        'it died 3 times in a row on work, and moving it to another login could not be asked (not moved: you were already asked about moving it off work), so it was not started there',
      );
      should(h.emitted.filter(entry => entry.type === 'warden.revive_refused')).have.length(1);
      should(h.journal.map(entry => entry.type)).containEql('fleet.warden_revive_move_held');
    });

    it('should read a mover that throws as held, an Error or not: an approval may be open', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { moveLogin: () => new Error('ferrets did not answer') });
      const odd = new WardenReviveService({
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
      const first = await run(h, [view('a', { agent: 'work' })], third());
      await odd.run(
        { fleet: [view('a', { agent: 'work' })], config: config(), revive: third(), nowMs: NOW },
        h.persist,
      );

      // Assert
      should(h.resumed).deepEqual([]);
      should(first.actions[0]?.detail).containEql('ferrets did not answer');
      should(
        h.journal.filter(entry => entry.type === 'fleet.warden_revive_move_held').map(entry => entry.data),
      ).containEql({
        sessionId: 'a',
        from: 'work',
        message: 'the mover is down',
      });
    });

    it('should not start it after a daemon restart lost the proposal it had already raised', async () => {
      // Arrange: the first sweep proposes; the daemon dies before the revive state is written, so the next sweep starts from
      // the old state, and the mover now says an approval is already open.
      let asked = 0;
      const h = harness(
        { a: [gone()] },
        {
          moveLogin: () =>
            ++asked === 1 ? proposed() : { kind: 'held', reason: 'you were already asked about moving it off work' },
        },
      );

      // Act
      await run(h, [view('a', { agent: 'work' })], third());
      const restarted = await run(h, [view('a', { agent: 'work' })], third());

      // Assert
      should(h.resumed).deepEqual([]);
      should(restarted.revived.size).equal(0);
      should(restarted.actions.map(action => action.outcome)).deepEqual(['held']);
    });

    it('should word the ask in the owner’s terms, not as an investigation verdict', async () => {
      // Arrange
      const reasons: string[] = [];
      const h = harness({ a: [gone()] });
      const service = new WardenReviveService({
        events: { read: async () => [gone()], emit: async () => undefined },
        resume: async () => ({ ok: true }),
        tmuxReady: async () => true,
        autoResume: async () => true,
        sleep: async () => undefined,
        notifyOwner: async () => undefined,
        moveLogin: async (_id, _from, _config, _now, because) => {
          reasons.push(because);
          return { kind: 'proposed', agent: 'home' };
        },
        journal: { record: () => undefined },
      });

      // Act
      await service.run(
        { fleet: [view('a', { agent: 'work' })], config: config(), revive: third(), nowMs: NOW },
        h.persist,
      );

      // Assert
      should(reasons).deepEqual(['it died 3 times in a row on work']);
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

  describe('a ferret that was moved to another login', () => {
    it('should count its deaths on the new login from one, not carry the old login’s on', async () => {
      // Arrange: one revive on A; the ferret was moved; one revive on B follows; it dies on B again within the quiet stretch.
      const events: Record<string, readonly ReviveEvent[]> = { a: [gone()] };
      const h = harness(events, { moveLogin: () => ({ kind: 'proposed', agent: 'home' }) });
      const onA: ReviveState = {
        ...EMPTY_REVIVE_STATE,
        sessions: {
          a: {
            revivedAt: ago(600),
            attempts: 1,
            crashRevives: 0,
            streak: { login: 'A', times: [ago(600)] },
            recent: [ago(600)],
          },
        },
      };

      // Act: dead on B (its first death there): revived, and the streak is B's own
      const first = await run(h, [view('a', { agent: 'B' })], onA);
      events.a = [gone(new Date(NOW + 110_000).toISOString())];
      const second = await h.service.run(
        {
          fleet: [view('a', { agent: 'B', finishedAt: new Date(NOW + 110_000).toISOString() })],
          config: config(),
          revive: first.revive,
          nowMs: NOW + 130_000,
        },
        h.persist,
      );

      // Assert: neither death on B is a third in a row, so no proposal is made
      should(first.revive.sessions.a?.streak).deepEqual({ login: 'B', times: [new Date(NOW).toISOString()] });
      should(h.moved).deepEqual([]);
      should(h.emitted.filter(entry => entry.type === 'warden.revive_planned').map(entry => entry.data)).deepEqual([
        { cause: 'terminal_gone', wave: 1, crash: 1 },
        { cause: 'terminal_gone', wave: 1, crash: 2 },
      ]);
      should(second.revived.has('a')).equal(true);
      should(second.revive.sessions.a?.streak?.times).have.length(2);
    });
  });

  describe('a death that changed after the plan', () => {
    const stopped = (id: string): readonly ReviveEvent[] => [{ type: 'session.stopped', time: ago(5), data: { id } }];

    it('should not start a ferret that was stopped after it was planned', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { afterPlan: stopped });

      // Act
      const result = await run(h, [view('a')]);

      // Assert
      should(h.resumed).deepEqual([]);
      should(result.revived.size).equal(0);
      should(result.actions.map(action => action.outcome)).deepEqual(['held']);
      should(result.actions[0]?.detail).containEql('its end changed after the revive was planned');
      should(h.emitted.filter(entry => entry.type === 'warden.revive_refused')).have.length(1);
      should(result.revive.sessions).deepEqual({});
    });

    it('should not start one that was finished, started by someone else, or ended again a different way', async () => {
      // Arrange
      const completed: ReviveEvent[] = [{ type: 'session.completed', time: ago(5), data: {} }];
      const running: ReviveEvent[] = [];
      const diedAgain = [gone(ago(2))];
      const cases = [completed, running, diedAgain];

      for (const after of cases) {
        const h = harness({ a: [gone()] }, { afterPlan: () => after });

        // Act
        const result = await run(h, [view('a')]);

        // Assert
        should(h.resumed).deepEqual([]);
        should(result.revived.size).equal(0);
      }
    });

    it('should not start it when the end at the same instant was altered: another cause is another death', async () => {
      // Arrange: planned as a vanished terminal; read again, the same instant now says the agent crashed.
      const crashedAtSameTime: ReviveEvent[] = [
        { type: 'session.exited', time: gone().time, data: { status: 'failed', exitCode: 2 } },
      ];
      const h = harness({ a: [gone()] }, { afterPlan: () => crashedAtSameTime });

      // Act
      const result = await run(h, [view('a')]);

      // Assert
      should(h.resumed).deepEqual([]);
      should(result.revived.size).equal(0);

      // Act again: the replacement cause must be judged instead of silently sharing the stale plan's refusal.
      const next = await run(h, [view('a')], result.revive);

      // Assert
      should(next.revived.has('a')).equal(true);
      should(h.resumed).have.length(1);
      should(h.resumed[0]?.message).containEql('agent crashed');
    });

    it('should tell the lead once when the replacement crash must stay stopped', async () => {
      // Arrange: the replacement crash reaches the resume guard, which must leave it stopped.
      const crash: ReviveEvent = { type: 'session.exited', time: gone().time, data: { status: 'failed', exitCode: 2 } };
      const h = harness(
        { a: [gone()] },
        { afterPlan: () => [crash], resume: () => ({ ok: false, reason: 'spend cap' }) },
      );

      // Act: stale plan, replacement crash, then a further sweep.
      const first = await run(h, [view('a')]);
      const second = await run(h, [view('a')], first.revive);
      await run(h, [view('a')], second.revive);

      // Assert
      should(h.resumed).have.length(1);
      should(h.leads).have.length(1);
      should(JSON.stringify(h.leads[0]?.cause)).containEql('spend cap');
    });

    it('should start it when the death is still the one that was planned', async () => {
      // Arrange
      const h = harness({ a: [gone()] }, { afterPlan: () => [gone()] });

      // Act
      const result = await run(h, [view('a')]);

      // Assert
      should(h.resumed).have.length(1);
      should(result.revived.has('a')).equal(true);
    });

    it('should read a journal that cannot be read again as changed', async () => {
      // Arrange
      let reads = 0;
      const h = harness({ a: [gone()] });
      const service = new WardenReviveService({
        events: {
          read: async () => (++reads > 1 ? Promise.reject(new Error('unreadable')) : [gone()]),
          emit: async () => undefined,
        },
        resume: async id => {
          h.resumed.push({ id, message: '' });
          return { ok: true };
        },
        tmuxReady: async () => true,
        autoResume: async () => true,
        sleep: async () => undefined,
        notifyOwner: async () => undefined,
        journal: { record: () => undefined },
      });

      // Act
      await service.run({ fleet: [view('a')], config: config(), revive: undefined, nowMs: NOW }, h.persist);

      // Assert
      should(h.resumed).deepEqual([]);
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

const boot = { now: () => 'boot-2', causes: () => [{ act: 'start', bootId: 'boot-1' }] };
const rebootView = (id: string, options: Parameters<typeof view>[1] = {}) => view(id, { agent: 'work', ...options });

describe('the machine restarted', () => {
  it('should revive a previously live ferret and say why, then never revive it twice after another daemon restart', async () => {
    const h = harness({ a: [gone()] }, { boot, tmux: () => true });
    const first = await run(h, [rebootView('a')]);
    should(first.revived.has('a')).be.true();
    should(h.resumed[0]?.message).containEql('the machine restarted');
    should(h.tmuxProbes()).equal(1);
    const restarted = harness({ a: [gone()] }, { boot, owed: false });
    const again = await run(restarted, [rebootView('a')], first.revive);
    should(again.revived.size).equal(0);
    should(restarted.resumed).deepEqual([]);
  });

  it('should do nothing on a clean daemon restart during the same machine boot', async () => {
    const h = harness({ a: [] }, { boot: { ...boot, causes: () => [{ act: 'start', bootId: 'boot-2' }] } });
    await run(h, [rebootView('a', { status: 'running' })]);
    should(h.resumed).deepEqual([]);
  });

  it('should retain ordinary crash recovery within the same known boot', async () => {
    const h = harness(
      { a: [gone()] },
      { owed: false, boot: { ...boot, causes: () => [{ act: 'start', bootId: 'boot-2' }] } },
    );
    await run(h, [rebootView('a')]);
    should(h.resumed[0]?.message).containEql('its terminal disappeared');
  });

  for (const actor of ['owner', 'lead', 'itself (signal done)'])
    it('should leave a stop by ' + actor + ' stopped, even when an old terminal exit looks revivable', async () => {
      const h = harness({ a: [gone()] }, { boot: { ...boot, causes: () => [{ act: 'stop', bootId: 'boot-1' }] } });
      const first = await run(h, [rebootView('a')]);
      await run(h, [rebootView('a')], first.revive);
      should(h.resumed).deepEqual([]);
      should(h.leads).have.length(0);
    });

  for (const evidence of [
    { kind: 'absent' },
    { kind: 'unavailable' },
    { kind: 'damaged', causes: [{ act: 'start', bootId: 'boot-1' }], unreadable: 1 },
    { kind: 'read', causes: [] },
    { kind: 'read', causes: [{ act: 'start', bootId: 'unknown' }] },
  ] satisfies RebootRead[])
    it('should hold incomplete evidence and tell its lead once: ' + JSON.stringify(evidence), async () => {
      const h = harness({ a: [gone()] }, { boot: { ...boot, causes: () => evidence } });
      const first = await run(h, [rebootView('a')]);
      await run(h, [rebootView('a')], first.revive);
      should(h.resumed).deepEqual([]);
      should(h.leads).have.length(1);
    });

  it('should hold when the current boot or the cause record cannot be read', async () => {
    for (const unknown of [true, false]) {
      const h = harness(
        { a: [gone()] },
        {
          boot: {
            now: () => (unknown ? undefined : 'boot-2'),
            causes: () => {
              if (!unknown) throw new Error('unreadable');
              return boot.causes();
            },
          },
        },
      );
      await run(h, [rebootView('a')]);
      should(h.resumed).deepEqual([]);
      should(h.leads).have.length(1);
    }
  });

  it('should not revive a crash that predated the machine restart, or a finished ferret', async () => {
    const h = harness(
      { a: [{ type: 'session.exited', time: ago(60), data: { status: 'failed', exitCode: 2 } }] },
      { boot, owed: false },
    );
    await run(h, [rebootView('a'), rebootView('finished', { status: 'completed' })]);
    should(h.resumed).deepEqual([]);
  });

  it('should recheck a stop that lands after the reboot plan', async () => {
    let reads = 0;
    const h = harness(
      { a: [gone()] },
      { boot: { ...boot, causes: () => (++reads === 1 ? boot.causes() : [{ act: 'stop', bootId: 'boot-2' }]) } },
    );
    const first = await run(h, [rebootView('a')]);
    await run(h, [rebootView('a')], first.revive);
    should(h.resumed).deepEqual([]);
    should(h.leads).have.length(0);
  });

  it('should bring five back in small waves, leads first, and preserve the breaker', async () => {
    const ids = ['lead', 'b1', 'b2', 'b3', 'b4'];
    const events = Object.fromEntries(ids.map(id => [id, [gone()]]));
    const h = harness(events, { boot });
    const fleet = ids.map(id => rebootView(id, id === 'lead' ? {} : { parent: 'lead' }));
    const first = await run(h, fleet);
    should(h.resumed.map(entry => entry.id)).deepEqual(ids);
    should(h.sleeps).deepEqual([10_000, 10_000]);
    // Every member of a revived wave dies again on the next sweep: the existing breaker must prevent a storm.
    for (const id of ids) events[id] = [gone(new Date(NOW + 20_000).toISOString())];
    const remount = harness(events, {
      boot: { ...boot, causes: () => [{ act: 'revive', bootId: 'boot-2' }] },
      owed: false,
    });
    const second = await remount.service.run(
      {
        fleet: ids.map(id => rebootView(id, { finishedAt: new Date(NOW + 20_000).toISOString() })),
        config: config(),
        revive: first.revive,
        nowMs: NOW + 40_000,
      },
      h.persist,
    );
    should(second.revive.breaker).not.equal(undefined);
    should(h.resumed).have.length(5);
  });
});

const rebootHarness = (events: Parameters<typeof harness>[0], options: Parameters<typeof harness>[1] = {}) =>
  harness(events, { boot, ...options });

describe('the brake that is open while the rest of a restart is handed over', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  /** Every one of the eight was revived 100 s ago (the first computer restart), so a death now is a quick one. */
  const earlier = (): ReviveState => ({
    ...EMPTY_REVIVE_STATE,
    sessions: Object.fromEntries(ids.map(id => [id, { revivedAt: ago(100), attempts: 1, crashRevives: 0 }])),
  });
  const shortBrake = config({ breakerMinutes: 1 });
  /** The eight are in the fleet all along; only the ones named in `dead` have ended, and only `owed` have been handed over to the Warden. */
  const world = (owed: Set<string>) => {
    const events: Record<string, ReviveEvent[]> = Object.fromEntries(ids.map(id => [id, [gone()]]));
    const h = harness(events, { boot, owedIds: owed });
    const handOver = (more: readonly string[]) => {
      for (const id of more) {
        owed.add(id);
        h.rows.set(id, { ferret: id, askedAt: ago(60), bootId: 'boot-2', token: id, phase: 'owed' });
      }
    };
    const look = (nowMs: number, revive: ReviveState | undefined, dead: readonly string[], finishedAt = ago(60)) => {
      const fleet = ids.map(id =>
        dead.includes(id) ? rebootView(id, { finishedAt }) : rebootView(id, { status: 'running' }),
      );
      h.setFleet(fleet);
      return h.service.run({ fleet, config: shortBrake, revive, nowMs }, h.persist);
    };
    return { h, events, handOver, look };
  };
  const opened = (h: Harness) => h.journal.filter(entry => entry.type === 'fleet.warden_revive_breaker_opened');
  /** Two ferrets die quickly and open the brake; six more are handed over ten seconds later, while it is open. */
  const openThenHandOver = async (w: ReturnType<typeof world>) => {
    const first = await w.look(NOW, earlier(), ['a', 'b']);
    w.handOver(['c', 'd', 'e', 'f', 'g', 'h']);
    const second = await w.look(NOW + 10_000, first.revive, ids);
    return { first, second, until: Date.parse(first.revive.breaker?.until ?? '') };
  };

  it('should close at the named time and bring all eight back, the brake opened once', async () => {
    // Arrange
    const w = world(new Set(['a', 'b']));
    const { second, until } = await openThenHandOver(w);

    // Act: the brake has closed
    const third = await w.look(until + 1_000, second.revive, ids);

    // Assert
    should(until).be.above(NOW);
    should(w.h.resumed.map(entry => entry.id).toSorted()).deepEqual(ids);
    should(third.revive.breaker).be.undefined();
    should(opened(w.h)).have.length(1);
  });

  it('should keep the marks across a daemon restart while the brake is open', async () => {
    // Arrange: a NEW daemon (a fresh harness) reads what the first one persisted while the brake was open
    const first = world(new Set(['a', 'b']));
    const { until } = await openThenHandOver(first);
    const kept = first.h.persisted.at(-1)?.revive;
    const again = world(new Set(ids));

    // Act
    const closed = await again.look(until + 1_000, kept, ids);

    // Assert: the eight deaths are all marked; the new daemon opens nothing and starts them all
    should(Object.keys(kept?.refused ?? {}).filter(key => key.startsWith('breaker:'))).have.length(8);
    should(closed.revive.breaker).be.undefined();
    should(again.h.resumed.map(entry => entry.id).toSorted()).deepEqual(ids);
  });

  describe('after the brake closed', () => {
    const marked = (): ReviveState => ({
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
      // The two deaths the closed brake already counted (its marks, `breaker:<id>@<time of death>`).
      refused: { [`breaker:a@${ago(60)}`]: ago(30), [`breaker:b@${ago(60)}`]: ago(30) },
    });

    it('should not count the deaths it already counted again', async () => {
      // Arrange
      const h = harness({ a: [gone(ago(60))], b: [gone(ago(60))] });

      // Act
      const result = await run(h, [view('a', { finishedAt: ago(60) }), view('b', { finishedAt: ago(60) })], marked());

      // Assert
      should(result.revive.breaker).be.undefined();
    });

    it('should still count a NEW death: two of them open it again', async () => {
      // Arrange
      const h = harness({ a: [gone(ago(20))], b: [gone(ago(20))] });

      // Act
      const result = await run(h, [view('a', { finishedAt: ago(20) }), view('b', { finishedAt: ago(20) })], marked());

      // Assert
      should(result.revive.breaker).not.be.undefined();
    });
  });
});

describe('the spend cap comes first', () => {
  it('should refuse a revive onto a login over its budget, with the budget’s own reason, and say so once', async () => {
    // Arrange
    const h = rebootHarness({ a: [gone()] }, { spendHeld: () => 'its login work is over its daily budget' });

    // Act
    const first = await run(h, [rebootView('a', { agent: 'work' })]);
    const second = await run(h, [rebootView('a', { agent: 'work' })], first.revive);

    // Assert
    should(h.resumed).deepEqual([]);
    should(first.actions.map(action => [action.outcome, action.detail])).deepEqual([
      ['held', 'Not started again after the machine restarted: its login work is over its daily budget.'],
    ]);
    should(second.actions[0]?.outcome).equal('held');
    should(h.emitted.filter(entry => entry.type === 'warden.revive_refused')).deepEqual([
      { id: 'a', type: 'warden.revive_refused', data: { why: 'refused:its login work is over its daily budget' } },
    ]);
  });

  it('should ask once per login however many ferrets are on it', async () => {
    // Arrange
    const asked: string[] = [];
    const h = rebootHarness(
      { a: [gone()], b: [gone()] },
      {
        spendHeld: login => {
          asked.push(login);
          return undefined;
        },
      },
    );

    // Act
    await run(h, [rebootView('a', { agent: 'work' }), rebootView('b', { agent: 'work' })]);

    // Assert
    should(asked).deepEqual(['work']);
    should(h.resumed).have.length(2);
  });

  it('should refuse when the spend cap cannot be read', async () => {
    // Arrange
    const h = rebootHarness(
      { a: [gone()] },
      {
        spendHeld: () => {
          throw new Error('facts unreadable');
        },
      },
    );

    // Act
    const result = await run(h, [rebootView('a', { agent: 'work' })]);

    // Assert
    should(result.revived.has('a')).equal(false);
  });

  it('should hold a ferret whose login is unknown', async () => {
    // Arrange
    const asked: string[] = [];
    const h = rebootHarness(
      { a: [gone()] },
      {
        spendHeld: login => {
          asked.push(login);
          return 'held';
        },
      },
    );

    // Act
    await run(h, [view('a')]);

    // Assert
    should(asked).deepEqual([]);
    should(h.resumed).have.length(0);
  });

  for (const why of ['a person holds it', 'an open question', 'an open proposal'])
    it(`should refuse a reboot revive for ${why}`, async () => {
      const h = rebootHarness({ a: [gone()] }, { ownerHold: () => why });
      const first = await run(h, [rebootView('a')]);
      await run(h, [rebootView('a')], first.revive);
      should(h.resumed).deepEqual([]);
      should(h.leads).have.length(1);
    });

  for (const withoutGuard of ['spend', 'hold'] as const)
    it(`should hold an unavailable ${withoutGuard} check`, async () => {
      const h = rebootHarness({ a: [gone()] }, { withoutGuard });
      await run(h, [rebootView('a')]);
      should(h.resumed).deepEqual([]);
    });

  it('should hold an owner-hold read that fails or changes just before resume', async () => {
    for (const fails of [true, false]) {
      let reads = 0;
      const h = rebootHarness(
        { a: [gone()] },
        {
          ownerHold: () => {
            if (fails) throw new Error('unreadable');
            return ++reads === 1 ? undefined : 'an owner question opened';
          },
        },
      );
      const first = await run(h, [rebootView('a')]);
      await run(h, [rebootView('a')], first.revive);
      should(h.resumed).deepEqual([]);
      should(h.leads).have.length(1);
    }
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
    should(h.notices[0]?.kind).equal('breaker');
    should(first.revive.breaker?.why).containEql('2 sessions died again within 2 minutes');
    should(h.journal.map(entry => entry.type)).containEql('fleet.warden_revive_breaker_opened');
    should(h.emitted).deepEqual([
      { id: 'a', type: 'warden.revive_refused', data: { why: 'breaker_open' } },
      { id: 'b', type: 'warden.revive_refused', data: { why: 'breaker_open' } },
    ]);
    should(second.revive.breaker).not.be.undefined();
  });

  it('should open when the members of one wave die across two sweeps, and not open again when it closes', async () => {
    // Arrange: a wave of three is revived; a dies again and is revived again; later b dies, alone.
    const iso = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();
    const events: Record<string, readonly ReviveEvent[]> = {
      a: [gone(ago(30))],
      b: [gone(ago(30))],
      c: [gone(ago(30))],
    };
    const h = harness(events);
    const first = await run(h, [
      view('a', { finishedAt: ago(30) }),
      view('b', { finishedAt: ago(30) }),
      view('c', { finishedAt: ago(30) }),
    ]);

    // Act
    events.a = [gone(iso(90_000))];
    const second = await h.service.run(
      {
        fleet: [
          view('a', { finishedAt: iso(90_000) }),
          view('b', { status: 'running' }),
          view('c', { status: 'running' }),
        ],
        config: config(),
        revive: first.revive,
        nowMs: NOW + 130_000,
      },
      h.persist,
    );
    events.b = [gone(iso(300_000))];
    const third = await h.service.run(
      {
        fleet: [
          view('a', { status: 'running' }),
          view('b', { finishedAt: iso(300_000) }),
          view('c', { status: 'running' }),
        ],
        config: config(),
        revive: second.revive,
        nowMs: NOW + 320_000,
      },
      h.persist,
    );

    // Assert: a's second death alone is its backoff's; b's death makes two of the three, so the breaker opens and b is not revived
    should(second.revive.breaker).be.undefined();
    should(second.revived.has('a')).equal(true);
    should(third.revive.breaker?.why).equal('2 of the 3 sessions revived together died again');
    should(third.revive.batches).deepEqual([]);
    should(h.resumed.map(entry => entry.id)).deepEqual(['a', 'b', 'c', 'a']);
    should(h.notices.map(notice => notice.sessionId)).deepEqual(['b']);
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
  const task: WardenFocusTask = { task: taskView({ title: 'Ship the thing' }) };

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

describe('reporting an interrupted command on reboot revival', () => {
  it('should add a proved command only to the revive message and omit a command it cannot read', async () => {
    for (const readable of [true, false]) {
      const h = rebootHarness(
        { a: [gone()] },
        {
          cutCommand: () => {
            if (!readable) throw new Error('transcript unreadable');
            return { program: 'make' };
          },
        },
      );
      await run(h, [rebootView('a')]);
      should(h.resumed).have.length(1);
      should(h.resumed[0]?.message.includes('A shell call to make was open')).equal(readable);
      should(JSON.stringify([h.journal, h.emitted, h.notices])).not.containEql('make the-project');
    }
  });
});
describe('durable reboot obligations, never timestamp guesses', () => {
  for (const event of [gone(), { type: 'session.exited', time: ago(60), data: { status: 'failed', signal: 9 } }])
    for (const rollback of [false, true])
      it(
        'ignores old deaths without a handoff even with a moved clock ' + JSON.stringify(event) + rollback,
        async () => {
          const h = harness({ a: [event] }, { boot, owed: false });
          await h.service.run(
            { fleet: [rebootView('a')], config: config(), nowMs: NOW - (rollback ? 3_600_000 : 0), revive: undefined },
            h.persist,
          );
          should(h.resumed).deepEqual([]);
        },
      );

  it('reconsiders a held spend cap after the candidate window, without retelling the lead', async () => {
    let held = true;
    const h = rebootHarness({ a: [gone()] }, { spendHeld: () => (held ? 'budget held' : undefined) });
    const first = await run(h, [rebootView('a')]);
    should(h.resumed).deepEqual([]);
    held = false;
    await h.service.run(
      { fleet: [rebootView('a')], config: config(), nowMs: NOW + 3_600_000, revive: first.revive },
      h.persist,
    );
    should(h.resumed).have.length(1);
  });

  it('asks load before a wave and each launch; a rising hold defers the remaining obligations', async () => {
    let high = true;
    let count = 0;
    const h = rebootHarness(
      { a: [gone()], b: [gone()] },
      {
        startsHeld: () => high,
        resume: () => {
          if (++count === 1) high = true;
          return { ok: true };
        },
      },
    );
    const first = await run(h, [rebootView('a'), rebootView('b')]);
    should(h.resumed).have.length(0);
    high = false;
    const second = await run(h, [rebootView('a'), rebootView('b')], first.revive);
    should(h.resumed.map(row => row.id)).deepEqual(['a']);
    high = false;
    await run(h, [rebootView('a', { status: 'running' }), rebootView('b')], second.revive);
    should(h.resumed.map(row => row.id)).deepEqual(['a', 'b']);
  });

  it('expires a held obligation after a day and never revives or tells again', async () => {
    const h = rebootHarness({ a: [gone()] });
    const first = await h.service.run(
      { fleet: [rebootView('a')], config: config(), nowMs: NOW + 86_400_000, revive: undefined },
      h.persist,
    );
    await h.service.run(
      { fleet: [rebootView('a')], config: config(), nowMs: NOW + 86_400_001, revive: first.revive },
      h.persist,
    );
    should(h.resumed).deepEqual([]);
    should(h.leads).have.length(1);
  });
});

it('rechecks machine load after the final read and keeps the obligation held', async () => {
  let high = false;
  const h = rebootHarness(
    { a: [gone()] },
    {
      startsHeld: () => high,
      focusCard: async () => {
        high = true;
        return undefined;
      },
    },
  );
  const first = await run(h, [rebootView('a')]);
  should(h.resumed).have.length(0);
  should(first.actions[0]?.detail).equal('machine load holds starts');
});

it('a daemon lost inside a launch cannot start that death twice or retell an earlier wave member', async () => {
  const owedIds = new Set(['a', 'b', 'c']);
  const events = { a: [gone()], b: [gone()], c: [gone()] };
  const fleet = ['a', 'b', 'c'].map(id => rebootView(id));
  const h = rebootHarness(events, {
    owedIds,
    resume: id => {
      if (id === 'b') throw new Error('daemon died during launch');
      return { ok: true };
    },
  });
  await h.service.run({ fleet, config: config(), nowMs: NOW, revive: undefined }, h.persist).then(
    () => {
      throw new Error('launch should be interrupted');
    },
    () => undefined,
  );
  should(h.resumed.map(row => row.id)).deepEqual(['a', 'b']);
  should([...owedIds]).deepEqual(['b', 'c']);
  const state = h.persisted.at(-1)?.revive;
  should(state?.sessions.b?.attempts).equal(1);
  const restarted = rebootHarness(events, { owedIds, rows: h.rows });
  await run(restarted, fleet, state);
  should(restarted.resumed.map(row => row.id)).deepEqual(['c']);
  should(restarted.leads.some(row => row.sessionId === 'a')).equal(false);
  should(JSON.stringify(restarted.leads.find(row => row.sessionId === 'b'))).containEql('cannot tell whether it did');
});

it('an unreadable switch during a wave holds the row; an explicit off closes it', async () => {
  for (const switched of [undefined, false]) {
    const owedIds = new Set(['a']);
    let reads = 0;
    const h = rebootHarness({ a: [gone()] }, { owedIds, autoResume: () => (++reads === 1 ? true : switched) });
    await run(h, [rebootView('a')]);
    should(h.resumed).have.length(0);
    should(owedIds.has('a')).equal(switched === undefined);
  }
});

it('a persisted hourly cap and breaker hold the obligation until the limit frees', async () => {
  for (const breaker of [false, true]) {
    const h = rebootHarness({ a: [gone()] });
    const before: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: ago(3600),
          attempts: 6,
          crashRevives: 0,
          restarts: [ago(3500), ago(3400), ago(3300), ago(3200), ago(3100), ago(3000)],
        },
      },
      ...(breaker ? { breaker: { openedAt: ago(20), until: new Date(NOW + 30_000).toISOString(), why: 'pause' } } : {}),
    };
    const first = await run(h, [rebootView('a')], before);
    should(h.resumed).have.length(0);
    const restarted = h.service;
    await restarted.run(
      { fleet: [rebootView('a')], config: config(), nowMs: NOW + 3_600_000, revive: first.revive },
      h.persist,
    );
    should(h.resumed).have.length(1);
  }
});

it('closes an obligation whose ferret is archived or has ended again after the handoff', async () => {
  const owedIds = new Set(['archived', 'a']);
  const h = rebootHarness({ a: [gone(new Date(NOW + 1000).toISOString())] }, { owedIds });
  await run(h, [rebootView('a')]);
  should([...owedIds]).deepEqual([]);
  should(h.resumed).have.length(0);
});

it('closes an obligation when a later launch is found on either checked cause read', async () => {
  for (const final of [true, false]) {
    let reads = 0;
    const h = rebootHarness(
      { a: [gone()] },
      {
        boot: {
          ...boot,
          causes: () => [{ act: 'start', bootId: 'boot-2', at: ago(final && ++reads === 1 ? 120 : 20) }],
        },
      },
    );
    const first = await run(h, [rebootView('a')]);
    await run(h, [rebootView('a')], first.revive);
    should(h.resumed).have.length(0);
    should(h.leads).have.length(0);
  }
});

it('closes a reboot obligation under a stopped ancestor, with one explanation', async () => {
  const owedIds = new Set(['a']);
  const h = rebootHarness({ a: [gone()] }, { owedIds });
  await run(h, [rebootView('a', { parent: 'lead' }), view('lead', { status: 'stopped' })]);
  should([...owedIds]).deepEqual([]);
  should(h.resumed).have.length(0);
});

it('incomplete ordinary cause evidence is refused and recorded once, without a reboot obligation', async () => {
  const h = harness({ a: [gone()] }, { owed: false, boot: { ...boot, causes: () => ({ kind: 'absent' }) } });
  const first = await run(h, [rebootView('a')]);
  await run(h, [rebootView('a')], first.revive);
  should(h.resumed).have.length(0);
  should(h.leads).have.length(1);
});

it('equal launch and handoff wall times never invent a later launch', async () => {
  const h = rebootHarness(
    { a: [gone()] },
    { boot: { ...boot, causes: () => [{ act: 'start', bootId: 'boot-1', at: ago(60) }] } },
  );
  await run(h, [rebootView('a')]);
  should(h.resumed).have.length(1);
});
