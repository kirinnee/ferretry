import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { TurnQuestionHeld } from '../../daemon/lib/over-guard.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  DONE_ASK_MESSAGE,
  DONE_MAX_ASKS_PER_LOOK,
  DONE_MAX_STOPS_PER_LOOK,
  DONE_REPLY_MS,
  DONE_IDLE_MS,
  DONE_REVIEW_REPLY_MS,
  DONE_REVIEW_WITHIN_MS,
  DONE_TICK_MS,
  DONE_STOP_ATTEMPTS,
  WardenDoneCheck,
  type DoneCheckPorts,
  type DoneConfig,
  type DoneFerret,
  type LeadRequest,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';
import { isoFromMs } from '../../daemon/lib/time.ts';
import { session } from './sweep-harness.ts';

const START = Date.parse('2026-12-20T20:00:00.000Z');
const MIN = 60_000;
const IDLE_AT = START - 15 * MIN;
const HEAD = 'a'.repeat(40);

const done = (id = 'f1', overrides: Partial<DoneFerret> = {}): DoneFerret => ({
  sessionId: id,
  name: `name-${id}`,
  launch: `pane-${id}`,
  handle: `pane-${id}`,
  state: 'idle',
  mode: 'auto',
  reviewer: false,
  waiting: false,
  finished: false,
  work: 'pushed',
  // Its verdict on PR 40 at the head GitHub names, originated two minutes before its turn ended, in a launch that began an hour
  // earlier (a reviewer's report).
  reports: [{ text: '40 r1: READY @aaaaaaaaaa', originatedAtMs: IDLE_AT - 2 * MIN - 1000 }],
  launchStartMs: IDLE_AT - 60 * MIN,
  pull: { number: 40, state: 'open', headSha: HEAD },
  idleSince: isoFromMs(IDLE_AT),
  liveHelpers: 0,
  pending: 'none',
  held: undefined,
  task: {
    id: `T-${id}`,
    category: 'active',
    prs: [{ number: 12, state: 'merged', mergedAtMs: START - 60 * MIN }],
  },
  ...overrides,
});

const view = (id: string, overrides: { mode?: 'auto' | 'interactive'; label?: string; at?: number } = {}) => {
  const base = session({
    id,
    status: 'running',
    mode: overrides.mode ?? 'auto',
    ...(overrides.label === undefined ? {} : { label: overrides.label }),
    state: { turnState: 'your-turn', turnStateAt: isoFromMs(overrides.at ?? IDLE_AT) },
  });
  return { ...base, config: { ...base.config, teammate: `name-${id}` } } as WardenSessionView;
};

function world(initial: { ids?: readonly string[]; sessions?: readonly WardenSessionView[] } = {}) {
  const ids = initial.ids ?? ['f1'];
  const state = {
    now: START,
    sessions: [...(initial.sessions ?? ids.map(id => view(id)))],
    facts: Object.fromEntries(ids.map(id => [id, done(id)])) as Record<string, DoneFerret | undefined>,
    config: { enabled: true, mayNudge: true, mayKill: true } as DoneConfig,
    memory: {} as Record<string, readonly string[]>,
    leadOutcome: 'lead' as 'lead' | 'unsent',
    delivered: true,
    askFails: false,
    /** The internet went between the check and the act: the port refuses with an OfflineRefusedError. */
    refuse: false,
    /** The over-without-done judge holds this idle's one question: the port throws TurnQuestionHeld. */
    judgeHolds: false,
    stopThrows: false,
    stopOutcome: undefined as 'moved' | 'noop' | undefined,
    beforeFacts: undefined as (() => void) | undefined,
    beforeConfirm: undefined as (() => void) | undefined,
    /** Runs while the last hold check is being made, after every other fact was read. */
    duringLastHold: undefined as (() => void) | undefined,
    /** The stop lands, then Ferrets throws. */
    stopThrowsLate: false,
    fleetFails: false,
    memoryFails: false,
    auditFails: false,
    /** Whether the fresh read of its composer proves it empty. */
    composerEmpty: true,
    /** The roster the fresh read answers; `undefined` is an incomplete one. */
    roster: 'complete' as 'complete' | 'incomplete' | 'throws',
    /** Whether the internet is definitely down right now. */
    offline: undefined as boolean | 'throws' | undefined,
    /** Facts the NEXT reads answer instead (one per read): the live read right before an act differing from the look's. */
    factsQueue: [] as (DoneFerret | undefined)[],
  };
  const asked: string[] = [];
  const stopCalls: { id: string; handle: string; reason: string }[] = [];
  const stopped: string[] = [];
  const told: LeadRequest[] = [];
  const actions: WardenAction[] = [];
  const journal: string[] = [];
  const factReads: string[] = [];
  const ports: DoneCheckPorts = {
    config: async () => state.config,
    fresh: async () => {
      if (state.fleetFails) throw new Error('fleet unreadable');
      if (state.roster === 'throws') throw new Error('roster unreadable');
      return state.roster === 'complete' ? state.sessions : undefined;
    },
    facts: async s => {
      factReads.push(s.config.id);
      state.beforeFacts?.();
      if (state.factsQueue.length > 0) return state.factsQueue.shift();
      return state.facts[s.config.id];
    },
    held: async id => {
      const held = state.facts[id]?.held;
      state.duringLastHold?.();
      return held;
    },
    idleSince: async id => state.facts[id]?.idleSince,
    composerEmpty: async () => state.composerEmpty,
    ask: async (id, message) => {
      if (state.refuse) throw new OfflineRefusedError();
      if (state.judgeHolds) throw new TurnQuestionHeld();
      if (state.askFails) throw new Error('refused');
      asked.push(`${id}:${message}`);
      return { delivered: state.delivered };
    },
    stopIf: async (id, handle, reason, confirm) => {
      stopCalls.push({ id, handle, reason });
      if (state.refuse) throw new OfflineRefusedError();
      if (state.stopThrows) throw new Error('would not stop');
      if (state.stopOutcome === 'moved') return 'moved';
      if (state.stopOutcome === 'noop') return 'stopped';
      state.beforeConfirm?.();
      if (!(await confirm())) return 'declined';
      stopped.push(id);
      if (state.stopThrowsLate) {
        state.sessions = state.sessions.map(each =>
          each.config.id === id ? ({ ...each, state: { status: 'stopped' } } as WardenSessionView) : each,
        );
        throw new Error('the history could not be written');
      }
      return 'stopped';
    },
    offlineNow: async () => {
      if (state.offline === 'throws') throw new Error('unreadable');
      return state.offline === true;
    },
    lead: async request => {
      told.push(request);
      return state.leadOutcome;
    },
    memory: {
      read: async () => {
        if (state.memoryFails) throw new Error('state damaged');
        return state.memory;
      },
      write: async next => {
        state.memory = next;
      },
    },
    record: async action => {
      if (state.auditFails) throw new Error('audit file unwritable');
      actions.push(action);
    },
    journal: { record: type => journal.push(type) },
    nowMs: () => state.now,
  };
  const boot = () => new WardenDoneCheck(ports);
  let check = boot();
  const phase = (id: string): string | undefined => state.memory[id]?.[3];
  return {
    state,
    asked,
    stopCalls,
    stopped,
    told,
    actions,
    journal,
    factReads,
    phase,
    look: async () => await check.look(),
    advance: (ms: number) => {
      state.now += ms;
    },
    /** A daemon restart: every in-memory fact is gone, the memory stays. */
    restart: () => {
      check = boot();
    },
  };
}

describe('the done check: a ferret that finished and never said so', () => {
  it('should ask once, wait ten minutes, stop it through the conditional stop and tell its lead once', async () => {
    // Arrange
    const w = world();

    // Act
    await w.look();
    const askedAfterFirst = [...w.asked];
    w.advance(DONE_REPLY_MS - MIN);
    await w.look();
    const stoppedEarly = [...w.stopCalls];
    w.advance(MIN);
    await w.look();
    await w.look();
    w.advance(30 * MIN);
    await w.look();

    // Assert: one question, one stop of the launch it saw with its reason, one word to the lead
    should(askedAfterFirst).eql([`f1:${DONE_ASK_MESSAGE}`]);
    should(w.asked).have.length(1);
    should(stoppedEarly).eql([]);
    should(w.stopCalls).eql([
      { id: 'f1', handle: 'pane-f1', reason: 'done: its PR #12 is merged, no reply in 10 min' },
    ]);
    should(w.stopped).eql(['f1']);
    should(w.told).have.length(1);
    should(w.told[0]).containDeep({ sessionId: 'f1', cause: { kind: 'finished', fact: 'its PR #12 is merged' } });
    should(w.actions.map(action => `${action.action}:${action.outcome}:${action.by}:${action.actor}`)).eql([
      'nudge:done:warden:auto',
      'stop:done:warden:auto',
    ]);
    should(w.phase('f1')).equal('told');
  });

  it('should ask and stop a reviewer in a working lane the same way: there is no direct stop', async () => {
    // Arrange
    const w = world();
    // It went idle exactly five minutes before the first look
    w.state.facts.f1 = done('f1', {
      reviewer: true,
      idleSince: isoFromMs(START - DONE_IDLE_MS),
      task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
    });

    // Act
    await w.look();
    const stopsBeforeQuestion = w.stopCalls.length;
    w.advance(DONE_REVIEW_WITHIN_MS - DONE_TICK_MS - DONE_IDLE_MS - 1);
    await w.look();
    const stoppedBeforeTheWindow = w.stopped.length;
    w.advance(1);
    await w.look();

    // Assert: case 6 is asked at five minutes idle and stopped one look short of ten minutes from idle
    should(stopsBeforeQuestion).equal(0);
    should(stoppedBeforeTheWindow).equal(0);
    should(w.asked).have.length(1);
    should(w.stopped).eql(['f1']);
    should(w.told[0]).containDeep({
      cause: {
        kind: 'finished',
        fact: 'its review of PR #40 is in: it sent its lead a verdict for the PR’s current head',
      },
    });
  });

  it('should stop a reviewer within ten minutes of going idle however far into a minute it went idle', async () => {
    // Arrange: the done check ticks once a minute (the instants START + k minutes); the reviewer goes idle 0, 30 and 59 s after one
    for (const offsetMs of [0, 30_000, 59_000]) {
      const idleAt = START + offsetMs;
      const w = world();
      w.state.facts.f1 = done('f1', {
        reviewer: true,
        idleSince: isoFromMs(idleAt),
        task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
      });

      // Act: tick until it is stopped
      let stoppedAt: number | undefined;
      for (let tick = 0; tick <= 20 && stoppedAt === undefined; tick++) {
        w.state.now = START + tick * MIN;
        await w.look();
        if (w.stopped.length > 0) stoppedAt = w.state.now;
      }

      // Assert: asked once, and stopped no later than ten minutes after it went idle
      should(w.asked).have.length(1);
      should(stoppedAt).be.a.Number();
      should((stoppedAt ?? Infinity) - idleAt).belowOrEqual(10 * MIN);
    }
  });

  it('should stop a reviewer whose verdict originated in its launch however late it was delivered, even after it went idle', async () => {
    // Arrange: sent before and after it went idle: only its own origin is read
    for (const originatedAtMs of [IDLE_AT - MIN, IDLE_AT + 30_000, IDLE_AT + 4 * MIN]) {
      const w = world();
      w.state.facts.f1 = done('f1', {
        reviewer: true,
        reports: [{ text: '40: READY @aaaaaaaaaa', originatedAtMs }],
        task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
      });

      // Act
      await w.look();
      w.advance(DONE_REVIEW_REPLY_MS);
      await w.look();

      // Assert
      should(w.asked).have.length(1);
      should(w.stopped).eql(['f1']);
    }
  });

  it('should ask and stop a reviewer that has no checkout of its own', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = done('f1', {
      reviewer: true,
      work: 'none',
      task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
    });

    // Act
    await w.look();
    w.advance(DONE_REPLY_MS);
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopped).eql(['f1']);
  });

  for (const [name, change] of [
    [
      'a push to its PR after the question (GitHub names another head)',
      { pull: { number: 40, state: 'open', headSha: 'c'.repeat(40) } },
    ],
    ['GitHub no longer naming its PR', { pull: undefined }],
    ['its PR closed', { pull: { number: 40, state: 'closed', headSha: HEAD } }],
    ['its verdict no longer being of the current launch', { launchStartMs: IDLE_AT - MIN }],
  ] as const)
    it(`should not stop a reviewer asked once its verdict stopped holding: ${name}`, async () => {
      // Arrange
      const w = world();
      w.state.facts.f1 = done('f1', {
        reviewer: true,
        task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
      });
      await w.look();

      // Act
      w.state.facts.f1 = done('f1', {
        reviewer: true,
        task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
        ...change,
      });
      w.advance(DONE_REPLY_MS);
      await w.look();

      // Assert
      should(w.asked).have.length(1);
      should(w.stopped).eql([]);
    });

  it('should never stop a builder waiting on a server run that answers "still working", whatever it does after', async () => {
    // Arrange: asked; it replies (a new turn ends later), and sits idle again for hours
    const w = await asked();

    // Act
    w.advance(2 * MIN);
    w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now - MIN) });
    w.state.sessions = [view('f1', { at: w.state.now - MIN })];
    await w.look();
    for (let hour = 0; hour < 3; hour += 1) {
      w.advance(60 * MIN);
      w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now - 59 * MIN) });
      await w.look();
    }

    // Assert: asked once, the episode ended on its reply, nothing was stopped or told, and it is never asked again
    should(w.asked).have.length(1);
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
    should(w.phase('f1')).equal('answered');
  });

  it('should cancel the episode when the ferret replies, and never ask or stop it for that fact again', async () => {
    // Arrange
    const w = await asked();

    // Act: a new turn ends later, then it sits idle for an hour
    w.advance(3 * MIN);
    w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now - MIN) });
    w.state.sessions = [view('f1', { at: w.state.now - MIN })];
    await w.look();
    w.advance(60 * MIN);
    w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now - 59 * MIN) });
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
    should(w.phase('f1')).equal('answered');
  });

  it('should cancel the episode when the ferret is working again, or its prompt cannot be read', async () => {
    // Arrange
    const working = await asked();
    const unreadable = await asked();

    // Act
    working.advance(DONE_REPLY_MS + MIN);
    working.state.facts.f1 = done('f1', { state: 'working', idleSince: undefined });
    await working.look();
    unreadable.advance(DONE_REPLY_MS + MIN);
    unreadable.state.facts.f1 = done('f1', { idleSince: undefined });
    await unreadable.look();

    // Assert
    for (const w of [working, unreadable]) {
      should(w.stopCalls).eql([]);
      should(w.phase('f1')).equal('answered');
    }
  });

  it('should not ask a second time after a restart in the middle of the episode, and still stop at ten minutes', async () => {
    // Arrange
    const w = await asked();

    // Act
    w.restart();
    w.advance(5 * MIN);
    await w.look();
    w.restart();
    w.advance(5 * MIN);
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopped).have.length(1);
    should(w.told).have.length(1);
  });

  it('should never stop a ferret whose question was only recorded when the daemon died', async () => {
    // Arrange
    const w = world();
    w.state.memory = {
      f1: ['pane-f1', 'pane-f1', 'T-f1:pr:12', 'asking', String(IDLE_AT), String(START), '0', 'its PR #12 is merged'],
    };

    // Act
    w.advance(30 * MIN);
    await w.look();

    // Assert
    should(w.asked).eql([]);
    should(w.stopCalls).eql([]);
    should(w.phase('f1')).equal('answered');
  });

  it('should not start the ten minutes for a question Mailbox only queued, and never stop for it', async () => {
    // Arrange
    const w = world();
    w.state.delivered = false;

    // Act
    await w.look();
    w.advance(30 * MIN);
    await w.look();

    // Assert
    should(w.stopCalls).eql([]);
    should(w.actions.map(action => action.outcome)).eql(['held']);
    should(w.phase('f1')).equal('answered');
  });

  it('should list a question that did not take, and never stop for it', async () => {
    // Arrange
    const w = world();
    w.state.askFails = true;

    // Act
    await w.look();
    w.advance(30 * MIN);
    await w.look();

    // Assert
    should(w.stopCalls).eql([]);
    should(w.actions.map(action => `${action.action}:${action.outcome}`)).eql(['nudge:failed']);
  });

  it('should tell the lead again on the next look when the first telling was not taken, and then once', async () => {
    // Arrange
    const w = world();
    w.state.leadOutcome = 'unsent';
    await w.look();
    w.advance(DONE_REPLY_MS);
    await w.look();

    // Act
    w.advance(MIN);
    await w.look();
    w.state.leadOutcome = 'lead';
    w.advance(MIN);
    await w.look();
    await w.look();

    // Assert
    should(w.stopped).have.length(1);
    should(w.told).have.length(3);
    should(w.phase('f1')).equal('told');
  });

  it('should close the episode when the ferret was stopped by someone else, and tell nobody', async () => {
    // Arrange
    const w = await asked();

    // Act
    w.advance(DONE_REPLY_MS + MIN);
    w.state.sessions = [
      {
        ...view('f1'),
        state: { status: 'stopped', turnState: 'your-turn', turnStateAt: isoFromMs(IDLE_AT) },
      } as WardenSessionView,
    ];
    await w.look();

    // Assert
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
    should(w.state.memory).eql({});
  });

  it('should tell the lead it ended, without claiming the stop, when nothing says whose end it was', async () => {
    // Arrange: the record says the stop was about to be made; the ferret is now ended
    const w = world();
    w.state.memory = {
      f1: ['pane-f1', 'pane-f1', 'T-f1:pr:12', 'stopping', String(IDLE_AT), String(START), '1', 'its PR #12 is merged'],
    };
    w.state.sessions = [{ ...view('f1'), state: { status: 'stopped' } } as WardenSessionView];

    // Act
    await w.look();

    // Assert
    should(w.told.map(each => each.cause)).eql([{ kind: 'finished', fact: 'its PR #12 is merged', unproven: true }]);
    should(w.stopCalls).eql([]);
  });

  it('should still tell the lead, unclaimed, of a ferret that ended although its stop threw', async () => {
    const w = await asked();
    w.state.stopThrowsLate = true;
    w.advance(DONE_REPLY_MS);
    await w.look();
    should(w.told).eql([]);
    w.restart();
    await w.look();
    await w.look();
    should(w.told.map(each => each.cause)).eql([{ kind: 'finished', fact: 'its PR #12 is merged', unproven: true }]);
    should(w.stopCalls).have.length(1);
  });

  it('should close the record of a ferret that is gone from the fleet', async () => {
    // Arrange
    const w = await asked();
    w.state.sessions = [];

    // Act
    await w.look();

    // Assert
    should(w.state.memory).eql({});
  });
});

/** A world where `f1` has been asked once and no time has passed. */
async function asked() {
  const w = world();
  await w.look();
  return w;
}

describe('the done check: proof before every act', () => {
  it('should re-read settings after the final facts read, including inside the conditional stop', async () => {
    for (const act of ['ask', 'stop']) {
      const w = act === 'ask' ? world() : await asked();
      if (act === 'stop') w.advance(DONE_REPLY_MS);
      let reads = 0;
      w.state.beforeFacts = () => {
        if (++reads === 2) w.state.config = { enabled: true, mayNudge: false, mayKill: false };
      };
      await w.look();
      should(w.stopped).eql([]);
      should(w.told).eql([]);
      should(w.asked).have.length(act === 'ask' ? 0 : 1);
    }
  });

  it('should refuse a turn that begins, or ends again, while the very last checks are being made', async () => {
    for (const idleSince of [undefined, isoFromMs(START + DONE_REPLY_MS - MIN)]) {
      for (const act of ['ask', 'stop']) {
        const w = act === 'ask' ? world() : await asked();
        if (act === 'stop') w.advance(DONE_REPLY_MS);
        w.state.duringLastHold = () => {
          const { idleSince: _was, ...rest } = done();
          w.state.facts.f1 = idleSince === undefined ? rest : { ...rest, idleSince };
        };
        await w.look();
        should(w.stopped).eql([]);
        should(w.asked).have.length(act === 'ask' ? 0 : 1);
      }
    }
  });

  it('should refuse when the owner turns it off while the last hold check is being made', async () => {
    for (const act of ['ask', 'stop']) {
      const w = act === 'ask' ? world() : await asked();
      if (act === 'stop') w.advance(DONE_REPLY_MS);
      w.state.duringLastHold = () => {
        w.state.config = { enabled: true, mayNudge: false, mayKill: false };
      };
      await w.look();
      should(w.stopped).eql([]);
      should(w.told).eql([]);
      should(w.asked).have.length(act === 'ask' ? 0 : 1);
    }
  });

  it('should refuse a person who took the screen after the facts were read', async () => {
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    let reads = 0;
    w.state.beforeFacts = () => {
      if (++reads !== 2) return;
      w.state.factsQueue = [done()];
      w.state.facts.f1 = done('f1', { held: 'a person opened its terminal' });
    };
    await w.look();
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should refuse a new prompt stamp arriving only inside confirm while the roster stamp stays unchanged', async () => {
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.beforeConfirm = () => {
      w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now - MIN) });
    };
    await w.look();
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
    should(w.state.sessions[0]?.state.turnStateAt).equal(isoFromMs(IDLE_AT));
    await w.look();
    w.restart();
    w.advance(60 * MIN);
    await w.look();
    should(w.asked).have.length(1);
    should(w.phase('f1')).equal('answered');
  });

  it('should pause declined stops for five full minutes, then retry', async () => {
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.factsQueue = [done(), done('f1', { held: 'a person holds it' })];
    await w.look();
    for (let minute = 0; minute < 5; minute++) {
      await w.look();
      should(w.stopCalls).have.length(1);
      w.advance(MIN);
    }
    await w.look();
    should(w.stopCalls).have.length(2);
    should(w.stopped).eql(['f1']);
  });

  it('should end the episode on a reply during the pause after a declined stop', async () => {
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.factsQueue = [done(), done('f1', { held: 'a person holds it' })];
    await w.look();
    w.advance(MIN);
    w.state.facts.f1 = done('f1', { idleSince: isoFromMs(w.state.now) });
    await w.look();
    w.advance(60 * MIN);
    w.restart();
    await w.look();
    should(w.phase('f1')).equal('answered');
    should(w.stopCalls).have.length(1);
    should(w.asked).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should record no stop and tell nobody when Ferrets returns OK without calling confirm for an ended target', async () => {
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.stopOutcome = 'noop';
    await w.look();
    w.restart();
    await w.look();
    should(w.phase('f1')).equal('answered');
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
    should(w.told).eql([]);
    should(w.actions.filter(action => action.action === 'stop')).eql([]);
    should(w.journal).not.containEql('fleet.warden_done_stopped');
  });
  const stale: readonly (readonly [string, (w: ReturnType<typeof world>) => void])[] = [
    [
      'an incomplete roster',
      w => {
        w.state.beforeConfirm = () => {
          w.state.roster = 'incomplete';
        };
      },
    ],
    [
      'an unreadable final roster',
      w => {
        w.state.beforeConfirm = () => {
          w.state.roster = 'throws';
        };
      },
    ],
    [
      'a target absent from the final roster',
      w => {
        w.state.beforeConfirm = () => {
          w.state.sessions = [];
        };
      },
    ],
    [
      'a changed idle turn',
      w => {
        w.state.facts.f1 = done('f1', { idleSince: isoFromMs(IDLE_AT + 1000) });
      },
    ],
    [
      'a prompt that is no longer positively idle',
      w => {
        w.state.facts.f1 = done('f1', { idleSince: undefined });
      },
    ],
    [
      'a new launch',
      w => {
        w.state.facts.f1 = done('f1', { launch: 'pane-other' });
      },
    ],
    [
      'a changed runner handle',
      w => {
        w.state.facts.f1 = done('f1', { handle: 'pane-other' });
      },
    ],
    [
      'a new helper',
      w => {
        w.state.facts.f1 = done('f1', { liveHelpers: 1 });
      },
    ],
    [
      'a new unread message',
      w => {
        w.state.facts.f1 = done('f1', { pending: 'some' });
      },
    ],
    [
      'a screen a person now holds',
      w => {
        w.state.facts.f1 = done('f1', { held: 'someone has a terminal of it open' });
      },
    ],
    [
      'a PR that reopened',
      w => {
        w.state.facts.f1 = done('f1', {
          task: {
            id: 'T-f1',
            category: 'active',
            prs: [
              { number: 12, state: 'merged', mergedAtMs: START - 60 * MIN },
              { number: 15, state: 'open' },
            ],
          },
        });
      },
    ],
    [
      'facts that cannot be read',
      w => {
        w.state.facts.f1 = undefined;
      },
    ],
    [
      'the setting turned off',
      w => {
        w.state.config = { enabled: true, mayNudge: true, mayKill: false };
      },
    ],
    [
      'the Warden turned off',
      w => {
        w.state.config = { enabled: false, mayNudge: true, mayKill: true };
      },
    ],
  ];

  for (const [name, change] of stale) {
    it(`should not stop on ${name} between the question and the stop`, async () => {
      // Arrange
      const w = await asked();
      w.advance(DONE_REPLY_MS);
      // The look itself still sees the original; only the read inside Ferrets' queue sees the change.
      const original = w.state.facts.f1;
      w.state.factsQueue = [original];
      change(w);

      // Act
      await w.look();

      // Assert
      should(w.stopped).eql([]);
      // The stop was reached and refused INSIDE the queue, not skipped by the look (a changed setting is the look's own refusal).
      should(w.stopCalls).have.length(name.startsWith('the ') ? 0 : 1);
    });
  }

  it('should not ask when the evidence is gone on the live read right before the question, and ask again later', async () => {
    // Arrange: the look sees a finished ferret; the read before the question finds a person on it
    const w = world();
    w.state.factsQueue = [done(), done('f1', { held: 'someone has a terminal of it open' })];

    // Act
    await w.look();
    const afterFirst = { asked: [...w.asked], memory: w.state.memory };
    w.state.factsQueue = [];
    await w.look();

    // Assert
    should(afterFirst.asked).eql([]);
    should(afterFirst.memory).eql({});
    should(w.journal).containEql('fleet.warden_done_held');
    should(w.asked).have.length(1);
  });

  it('should keep the question and wait while the queue declines the stop, spending no attempt, and stop once the check says yes', async () => {
    // Arrange
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    const flaky = () => {
      w.state.factsQueue = [done(), done('f1', { held: 'a person holds it' })];
    };

    // Act
    for (let attempt = 0; attempt < DONE_STOP_ATTEMPTS + 1; attempt += 1) {
      flaky();
      await w.look();
      w.advance(6 * MIN);
    }
    const whileDeclined = [...w.stopped];
    const phaseWhileDeclined = w.phase('f1');
    w.state.factsQueue = [];
    await w.look();

    // Assert: declined more often than the attempts allow, never given up, then stopped once
    should(whileDeclined).eql([]);
    should(phaseWhileDeclined).equal('asked');
    should(w.stopCalls).have.length(DONE_STOP_ATTEMPTS + 2);
    should(w.stopped).have.length(1);
  });

  it('should not stop when the last look itself fails, and stop once it reads again', async () => {
    // Arrange
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.roster = 'throws';

    // Act
    await w.look();
    const whileFailing = [...w.stopped];
    const phaseWhileFailing = w.phase('f1');
    w.state.roster = 'complete';
    w.advance(6 * MIN);
    await w.look();

    // Assert
    should(whileFailing).eql([]);
    should(phaseWhileFailing).equal('asked');
    should(w.stopped).eql(['f1']);
  });

  it('should forget the episode when Ferrets says the ferret moved to another launch', async () => {
    // Arrange
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.stopOutcome = 'moved';

    // Act
    await w.look();

    // Assert
    should(w.state.memory).eql({});
    should(w.told).eql([]);
  });

  it('should retry a stop that threw after a pause, and stop retrying after the attempts are spent', async () => {
    // Arrange
    const w = await asked();
    w.state.stopThrows = true;
    w.advance(DONE_REPLY_MS);

    // Act
    for (let look = 0; look < 6; look += 1) {
      await w.look();
      w.advance(MIN);
    }
    for (let look = 0; look < 6; look += 1) {
      w.advance(6 * MIN);
      await w.look();
    }

    // Assert
    should(w.stopCalls).have.length(DONE_STOP_ATTEMPTS);
    should(w.actions.filter(action => action.action === 'stop' && action.outcome === 'failed')).have.length(
      DONE_STOP_ATTEMPTS,
    );
    should(w.told).eql([]);
    should(w.phase('f1')).equal('answered');
  });
});

describe('the done check: state', () => {
  it('should preserve an asked episode when a restart first sees an incomplete roster without its target', async () => {
    const w = await asked();
    const sessions = w.state.sessions;
    w.restart();
    w.state.roster = 'incomplete';
    w.state.sessions = [];
    await w.look();
    should(w.phase('f1')).equal('asked');
    w.restart();
    w.state.roster = 'complete';
    w.state.sessions = sessions;
    await w.look();
    should(w.asked).have.length(1);
    w.advance(DONE_REPLY_MS);
    await w.look();
    should(w.stopped).have.length(1);
  });

  it('should keep a corrupt receipt conservatively across restarts and repeated looks', async () => {
    const w = world();
    w.state.memory = { f1: ['broken'] };
    for (let look = 0; look < 3; look++) {
      w.restart();
      await w.look();
      w.advance(60 * MIN);
    }
    should(w.state.memory.f1).eql(['broken']);
    should(w.asked).eql([]);
    should(w.stopped).eql([]);
  });

  it('should keep an asked receipt when the runner handle is unknown for one look after a restart', async () => {
    const w = await asked();
    w.restart();
    w.state.facts.f1 = done('f1', { handle: undefined });
    await w.look();
    should(w.phase('f1')).equal('asked');
    w.restart();
    w.state.facts.f1 = done();
    await w.look();
    should(w.asked).have.length(1);
    w.advance(DONE_REPLY_MS);
    await w.look();
    should(w.stopped).have.length(1);
  });

  it('should treat an old counter-based receipt as answered on the same runner handle', async () => {
    const w = world();
    w.state.memory = {
      f1: ['L3', 'pane-f1', 'T-f1:pr:12', 'asked', String(IDLE_AT), String(START), '0', 'its PR #12 is merged'],
    };
    w.restart();
    w.advance(DONE_REPLY_MS);
    await w.look();
    await w.look();
    should(w.asked).eql([]);
    should(w.stopped).eql([]);
    should(w.told).eql([]);
  });
  it('should keep an asked record when the audit write fails, and ask each of two candidates once across a restart', async () => {
    // Arrange: two ferrets, and an audit file that cannot be written
    const w = world({ ids: ['a', 'b'] });
    w.state.auditFails = true;

    // Act
    await w.look();
    w.restart();
    w.advance(MIN);
    await w.look();
    w.restart();
    await w.look();

    // Assert: both asked exactly once, both records kept, the failure journalled
    should(w.asked.sort()).eql([`a:${DONE_ASK_MESSAGE}`, `b:${DONE_ASK_MESSAGE}`]);
    should(w.phase('a')).equal('asked');
    should(w.phase('b')).equal('asked');
    should(w.journal).containEql('fleet.warden_done_audit_failed');
  });

  it('should keep the record of a stop when its audit line fails, and still tell the lead', async () => {
    // Arrange
    const w = world();
    await w.look();
    w.state.auditFails = true;
    w.advance(DONE_REPLY_MS);

    // Act
    await w.look();

    // Assert
    should(w.stopped).eql(['f1']);
    should(w.told).have.length(1);
    should(w.phase('f1')).equal('told');
  });

  it('should leave every other ferret alone when one ferret’s read throws', async () => {
    // Arrange
    const w = world({ ids: ['f1', 'f2'] });
    Object.defineProperty(w.state.facts, 'f1', {
      get: () => {
        throw new Error('boom');
      },
      enumerable: true,
    });

    // Act
    await w.look();

    // Assert
    should(w.asked).eql([`f2:${DONE_ASK_MESSAGE}`]);
    should(w.journal).containEql('fleet.warden_done_failed');
  });

  it('should journal and leave everything alone when the fleet or the memory cannot be read', async () => {
    // Arrange
    const noFleet = world();
    noFleet.state.fleetFails = true;
    const noMemory = world();
    noMemory.state.memoryFails = true;

    // Act
    await noFleet.look();
    await noMemory.look();

    // Assert
    should(noFleet.asked).eql([]);
    should(noMemory.asked).eql([]);
    should(noFleet.journal).eql(['fleet.warden_done_failed']);
    should(noMemory.journal).eql(['fleet.warden_done_failed']);
  });
});

const MOVED = 'b'.repeat(40);
const READY_PR = { number: 31, state: 'open' as const };
/** GitHub's own answer, read with the facts: this PR, open, not a draft, green at HEAD. */
const LIVE = { number: 31, state: 'open', headSha: HEAD, draft: false, ci: 'passing' } as const;
/** Its READY verdict for PR 31 at HEAD, delivered two minutes before its turn ended. */
const READY_REPORT = {
  text: '31 r1: READY @aaaaaaaaaa',
  originatedAtMs: IDLE_AT - 2 * MIN - 1000,
};
const ready = (overrides: Partial<DoneFerret> = {}): DoneFerret =>
  done('f1', {
    work: 'pushed',
    workHead: HEAD,
    pull: LIVE,
    reports: [READY_REPORT],
    task: { id: 'T9', category: 'shipped', prs: [READY_PR] },
    ...overrides,
  });

describe('the done check: a builder that waits for its merge', () => {
  it('should ask, wait ten minutes, stop and tell its lead once, with its work pushed and on the head the checks passed at', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();

    // Act
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready();
    await w.look();
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopCalls).eql([
      { id: 'f1', handle: 'pane-f1', reason: 'done: its PR #31 is ready and waits for its merge, no reply in 10 min' },
    ]);
    should(w.told).have.length(1);
    should(w.told[0]).containDeep({ cause: { kind: 'finished', fact: 'its PR #31 is ready and waits for its merge' } });
    should(JSON.stringify(w.state.memory.f1)).containEql(HEAD);
  });

  it('should not stop it when it pushed again after the question: the new head is another fact', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready({ workHead: MOVED, pull: { ...LIVE, headSha: MOVED } });

    // Act
    await w.look();

    // Assert: nothing was tried, nothing was said
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
  });

  it('should not stop it when its checkout moved off the checked head inside the stop’s last read', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready();
    let reads = 0;
    w.state.beforeFacts = () => {
      if (++reads !== 2) return;
      w.state.facts.f1 = ready({ workHead: MOVED });
    };

    // Act
    await w.look();

    // Assert: tried, and refused inside the queue's own check
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
    should(w.told).eql([]);
  });

  it('should not stop it when somebody else advanced the PR on GitHub after the question, the checkout and Board’s snapshot still at the old head', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);

    // Act: the stop's own read of GitHub names a newer head
    w.state.facts.f1 = ready({ pull: { ...LIVE, headSha: MOVED } });
    await w.look();

    // Assert
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
  });

  it('should not stop it when GitHub moves the PR inside the stop’s last read', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready();
    let reads = 0;
    w.state.beforeFacts = () => {
      if (++reads !== 2) return;
      w.state.facts.f1 = ready({ pull: { ...LIVE, headSha: MOVED } });
    };

    // Act
    await w.look();

    // Assert
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should not stop it when its work turns unpushed inside the stop’s last read', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready();
    let reads = 0;
    w.state.beforeFacts = () => {
      if (++reads !== 2) return;
      w.state.facts.f1 = ready({ work: 'unproven', workHead: undefined });
    };

    // Act
    await w.look();

    // Assert
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should not stop it when GitHub says, inside the stop’s last read, that its PR was converted to a draft', async () => {
    // Arrange
    const w = world();
    w.state.facts.f1 = ready();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.facts.f1 = ready();
    let reads = 0;
    w.state.beforeFacts = () => {
      if (++reads !== 2) return;
      w.state.facts.f1 = ready({ pull: { ...LIVE, draft: true } });
    };

    // Act
    await w.look();

    // Assert
    should(w.stopCalls).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should not stop it when GitHub’s checks stop passing, or cannot be read in full, inside the stop’s last read', async () => {
    for (const ci of ['failing', undefined] as const) {
      // Arrange
      const w = world();
      w.state.facts.f1 = ready();
      await w.look();
      w.advance(DONE_REPLY_MS);
      w.state.facts.f1 = ready();
      let reads = 0;
      w.state.beforeFacts = () => {
        if (++reads !== 2) return;
        w.state.facts.f1 = ready({ pull: { ...LIVE, ci } });
      };

      // Act
      await w.look();

      // Assert
      should(w.stopped).eql([]);
    }
  });
});

describe('the done check: the composer fence', () => {
  const reviewed = (w: ReturnType<typeof world>) => {
    w.state.facts.f1 = done('f1', { reviewer: true, task: REVIEW });
  };

  it('should not type the question into a composer that is not provably empty, and ask again once it is', async () => {
    // Arrange
    const w = world();
    reviewed(w);
    w.state.composerEmpty = false;

    // Act
    await w.look();
    const askedBlocked = [...w.asked];
    w.state.composerEmpty = true;
    await w.look();

    // Assert
    should(askedBlocked).eql([]);
    should(w.asked).have.length(1);
  });

  it('should not stop a ferret whose composer holds unsent words at the very last read, and stop once it is empty', async () => {
    // Arrange
    const w = world();
    reviewed(w);
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.beforeConfirm = () => {
      w.state.composerEmpty = false;
    };

    // Act
    await w.look();
    const stoppedWhileTyped = [...w.stopped];
    w.state.beforeConfirm = undefined;
    w.state.composerEmpty = true;
    w.advance(5 * MIN);
    await w.look();

    // Assert
    should(stoppedWhileTyped).eql([]);
    should(w.told).have.length(1);
    should(w.stopped).eql(['f1']);
  });
});

describe('the done check: pace', () => {
  it('should ask at most the budget of ferrets in one look, and the rest on the next ones', async () => {
    // Arrange
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const w = world({ ids });

    // Act
    await w.look();
    const first = w.asked.length;
    await w.look();
    await w.look();

    // Assert
    should(first).equal(DONE_MAX_ASKS_PER_LOOK);
    should(w.asked).have.length(ids.length);
    should(new Set(w.asked).size).equal(ids.length);
  });

  it('should stop at most the budget of ferrets in one look', async () => {
    // Arrange
    const ids = ['a', 'b', 'c', 'd'];
    const w = world({ ids });
    for (let look = 0; look < 3; look += 1) await w.look();
    w.advance(DONE_REPLY_MS);

    // Act
    await w.look();
    const first = w.stopped.length;
    await w.look();
    await w.look();

    // Assert
    should(first).equal(DONE_MAX_STOPS_PER_LOOK);
    should(w.stopped).have.length(ids.length);
  });
});

const REVIEW = {
  id: 'T2',
  category: 'active',
  prs: [{ number: 40, state: 'open' }],
} as const;

describe('what the done check never touches', () => {
  const never: readonly (readonly [string, DoneFerret | undefined])[] = [
    ['a ferret the owner started (interactive)', done('f1', { mode: 'interactive' })],
    ['a lead with a live helper', done('f1', { liveHelpers: 2 })],
    ['a screen a person holds', done('f1', { held: 'someone has a terminal of it open' })],
    ['a ferret that declared long work', done('f1', { workingUntil: isoFromMs(START + 4 * 60 * MIN) })],
    ['a ferret that declared a wait', done('f1', { waiting: true })],
    ['a ferret with an unread or queued message', done('f1', { pending: 'some' })],
    ['a ferret whose messages could not be read', done('f1', { pending: 'unknown' })],
    [
      'a ferret whose task still has an open PR',
      done('f1', {
        task: { id: 'T', category: 'active', prs: [{ number: 12, state: 'open' }] },
      }),
    ],
    ['a ferret with no task', done('f1', { task: undefined })],
    ['a ferret whose facts could not be read', undefined],
    ['a ferret that said it is done', done('f1', { finished: true, task: undefined })],
    ['a ready PR whose work is not pushed', ready({ work: 'unproven', workHead: undefined })],
    ['a ready PR with no checkout of its own to prove pushed', ready({ work: 'none', workHead: undefined })],
    ['a PR GitHub says is a draft', ready({ pull: { ...LIVE, draft: true } })],
    ['a PR GitHub does not say is ready (draft flag missing)', ready({ pull: { ...LIVE, draft: undefined } })],
    ['a PR whose checks do not read in full', ready({ pull: { ...LIVE, ci: undefined } })],
    [
      'a builder that only sent a progress update',
      ready({ reports: [{ ...READY_REPORT, text: 'External test still running' }] }),
    ],
    ['a PR GitHub was not asked about, or did not answer for', ready({ pull: undefined })],
    ['a builder that reported nothing to its lead', ready({ reports: [] })],
    ['a builder that said NOT READY', ready({ reports: [{ ...READY_REPORT, text: '31: NOT READY @aaaaaaaaaa' }] })],
    [
      'a reviewer whose screen a person holds',
      done('f1', { reviewer: true, held: 'someone has a terminal of it open', task: REVIEW }),
    ],
    ['a reviewer with a message waiting', done('f1', { reviewer: true, pending: 'some', task: REVIEW })],
    ['an interactive reviewer', done('f1', { reviewer: true, mode: 'interactive', task: REVIEW })],
    ['a reviewer with a live helper', done('f1', { reviewer: true, liveHelpers: 1, task: REVIEW })],
    [
      'a reviewer whose checkout is dirty, ahead or unread',
      done('f1', { reviewer: true, work: 'unproven', task: REVIEW }),
    ],
    [
      'a reviewer whose PR is unknown',
      done('f1', { reviewer: true, task: { ...REVIEW, prs: [{ number: 40, state: 'unknown' }] } }),
    ],
    [
      'a reviewer whose PR is closed',
      done('f1', { reviewer: true, task: { ...REVIEW, prs: [{ number: 40, state: 'closed' }] } }),
    ],
    ['a reviewer that sent its lead no report', done('f1', { reviewer: true, reports: [], task: REVIEW })],
    [
      'a reviewer whose lead’s ledger could not be read',
      done('f1', { reviewer: true, reports: undefined, task: REVIEW }),
    ],
    [
      'a reviewer that only sent its lead a progress update',
      done('f1', {
        reviewer: true,
        reports: [{ text: 'Still running external tests. No verdict yet.', originatedAtMs: IDLE_AT - 3 * MIN }],
        task: REVIEW,
      }),
    ],
    [
      'a relaunched reviewer whose only verdict is of its previous launch',
      done('f1', {
        reviewer: true,
        reports: [{ text: '40: READY @aaaaaaaaaa', originatedAtMs: IDLE_AT - 3 * MIN }],
        launchStartMs: IDLE_AT - 2 * MIN,
        task: REVIEW,
      }),
    ],
    [
      'a reviewer whose launch could not be dated',
      done('f1', { reviewer: true, launchStartMs: undefined, task: REVIEW }),
    ],
    [
      'a reviewer whose verdict names an older head',
      done('f1', {
        reviewer: true,
        reports: [{ text: '40: READY @bbbbbbbbbb', originatedAtMs: IDLE_AT - 3 * MIN }],
        task: REVIEW,
      }),
    ],
    ['a reviewer whose PR GitHub did not name just now', done('f1', { reviewer: true, pull: undefined, task: REVIEW })],
    ['a reviewer with no PR to review', done('f1', { reviewer: true, task: { ...REVIEW, prs: [] } })],
    ['a reviewer whose task is not started', done('f1', { reviewer: true, task: { ...REVIEW, category: 'backlog' } })],
  ];
  for (const [name, facts] of never) {
    it(`should leave ${name} untouched, however long it idles`, async () => {
      // Arrange
      const w = world();
      w.state.facts.f1 = facts;

      // Act
      await w.look();
      w.advance(2 * 60 * MIN);
      await w.look();

      // Assert
      should(w.asked).eql([]);
      should(w.stopCalls).eql([]);
      should(w.told).eql([]);
      should(w.actions).eql([]);
      should(w.state.memory).eql({});
    });
  }

  it('should not even read an interactive session, a warden, a working ferret or one that idled only a minute', async () => {
    // Arrange
    const w = world({
      sessions: [
        view('mine', { mode: 'interactive' }),
        view('w', { label: 'fleet-warden' }),
        view('new', { at: START - MIN }),
        {
          ...view('busy'),
          state: { status: 'running', turnState: 'working', turnStateAt: isoFromMs(IDLE_AT) },
        } as WardenSessionView,
        {
          ...view('asking'),
          state: { status: 'awaiting_user', turnState: 'needs-input', turnStateAt: isoFromMs(IDLE_AT) },
        } as WardenSessionView,
        { ...view('lineage'), config: { ...view('lineage').config, wardenLineage: true } } as WardenSessionView,
      ],
    });

    // Act
    await w.look();

    // Assert
    should(w.factReads).eql([]);
  });

  it('should do nothing at all while the Warden is off, and ask or stop only as far as the owner allows', async () => {
    // Arrange
    const off = world();
    off.state.config = { enabled: false, mayNudge: true, mayKill: true };
    const noKill = world();
    noKill.state.config = { enabled: true, mayNudge: true, mayKill: false };
    const noNudge = world();
    noNudge.state.config = { enabled: true, mayNudge: false, mayKill: true };

    // Act
    for (const w of [off, noKill, noNudge]) {
      await w.look();
      w.advance(DONE_REPLY_MS);
      await w.look();
    }

    // Assert
    for (const w of [off, noKill, noNudge]) {
      should(w.asked).eql([]);
      should(w.stopCalls).eql([]);
    }
  });

  it('should not stop a ferret whose owner switched stopping off between the question and the stop', async () => {
    // Arrange
    const w = await asked();
    w.advance(DONE_REPLY_MS);
    w.state.config = { enabled: true, mayNudge: true, mayKill: false };

    // Act
    await w.look();

    // Assert
    should(w.stopCalls).eql([]);
    should(w.stopped).eql([]);
  });
});

describe('the done check while the judge holds the idle’s one question', () => {
  it('should write nothing and ask nothing, then ask at the tick where the judge no longer holds it', async () => {
    const w = world();
    w.state.judgeHolds = true;
    await w.look();
    await w.look();
    should(w.asked).eql([]);
    should(w.phase('f1')).be.undefined();
    should(w.actions).eql([]);
    w.state.judgeHolds = false;
    await w.look();
    should(w.asked).eql([`f1:${DONE_ASK_MESSAGE}`]);
    should(w.phase('f1')).equal('asked');
  });
});

describe('the done check while the internet is down', () => {
  it('should skip the question, writing and typing nothing, and ask it once the network is back', async () => {
    const w = world();
    w.state.offline = true;
    await w.look();
    await w.look();
    should(w.asked).eql([]);
    should(w.phase('f1')).be.undefined();
    w.state.offline = false;
    await w.look();
    should(w.asked).eql([`f1:${DONE_ASK_MESSAGE}`]);
  });

  it('should skip the stop, spending no attempt and telling no lead, then stop once the network is back', async () => {
    const w = world();
    await w.look();
    w.advance(DONE_REPLY_MS + MIN);
    w.state.offline = true;
    await w.look();
    await w.look();
    should(w.stopCalls).eql([]);
    should(w.told).eql([]);
    w.state.offline = false;
    await w.look();
    should(w.stopCalls).have.length(1);
  });

  it('should act as before when the question cannot be answered', async () => {
    const w = world();
    w.state.offline = 'throws';
    await w.look();
    should(w.asked).have.length(1);
  });

  it('should ask again online, with nothing recorded, when the question was refused at the call because the internet went', async () => {
    const w = world();
    w.state.refuse = true;
    await w.look();
    should(w.phase('f1')).be.undefined();
    should(w.actions).eql([]);
    w.state.refuse = false;
    for (let look = 0; look < 6; look += 1) {
      w.advance(10 * MIN);
      await w.look();
    }
    should(w.asked).have.length(1);
  });

  it('should spend no attempt and audit nothing when the stop was refused at the call because the internet went', async () => {
    const w = await asked();
    w.state.refuse = true;
    w.advance(DONE_REPLY_MS);
    await w.look();
    should(w.actions.filter(action => action.action === 'stop')).eql([]);
    should(w.phase('f1')).equal('asked');
    w.state.refuse = false;
    w.advance(MIN);
    await w.look();
    should(w.stopped).eql(['f1']);
  });
});
