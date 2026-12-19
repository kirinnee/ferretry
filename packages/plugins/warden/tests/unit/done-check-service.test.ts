import { describe, it } from 'bun:test';
import should from 'should';
import {
  DONE_ASK_MESSAGE,
  DONE_REPLY_MS,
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

const START = Date.parse('2026-12-19T20:00:00.000Z');
const MIN = 60_000;
const IDLE_AT = START - 15 * MIN;

const done = (overrides: Partial<DoneFerret> = {}): DoneFerret => ({
  sessionId: 'f1',
  name: 'builder',
  launch: 'L1',
  state: 'idle',
  mode: 'auto',
  reviewer: false,
  waiting: false,
  finished: false,
  idleSince: isoFromMs(IDLE_AT),
  liveHelpers: 0,
  pending: 'none',
  held: undefined,
  task: { id: 'F1', category: 'review', prs: [{ number: 12, state: 'merged' }], reviewLinked: false },
  ...overrides,
});

const reviewer = (): DoneFerret =>
  done({
    reviewer: true,
    task: { id: 'F2', category: 'review', prs: [{ number: 13, state: 'open' }], reviewLinked: true },
  });

const view = (id: string, overrides: { mode?: 'auto' | 'interactive'; label?: string; at?: number } = {}) => {
  const base = session({
    id,
    status: 'running',
    mode: overrides.mode ?? 'auto',
    ...(overrides.label === undefined ? {} : { label: overrides.label }),
    state: { turnState: 'your-turn', turnStateAt: isoFromMs(overrides.at ?? IDLE_AT) },
  });
  return { ...base, config: { ...base.config, teammate: id === 'f1' ? 'builder' : id } } as WardenSessionView;
};

function world(
  initial: { sessions?: readonly WardenSessionView[]; facts?: Record<string, DoneFerret | undefined> } = {},
) {
  const state = {
    now: START,
    sessions: [...(initial.sessions ?? [view('f1')])],
    facts: { f1: done(), ...initial.facts } as Record<string, DoneFerret | undefined>,
    config: { enabled: true, mayNudge: true, mayKill: true } as DoneConfig,
    memory: {} as Record<string, readonly string[]>,
    leadOutcome: 'lead' as 'lead' | 'unsent',
    delivered: true,
    askFails: false,
    stopFails: false,
    fleetFails: false,
    memoryFails: false,
    /** Facts the NEXT read answers instead (one per read): the live read right before an act differing from the look's. */
    factsQueue: [] as (DoneFerret | undefined)[],
  };
  const asked: string[] = [];
  const stopped: { id: string; reason: string }[] = [];
  const told: LeadRequest[] = [];
  const actions: WardenAction[] = [];
  const journal: string[] = [];
  const factReads: string[] = [];
  const ports: DoneCheckPorts = {
    config: async () => state.config,
    fleet: async () => {
      if (state.fleetFails) throw new Error('fleet unreadable');
      return state.sessions;
    },
    facts: async s => {
      factReads.push(s.config.id);
      return state.factsQueue.length > 0 ? state.factsQueue.shift() : state.facts[s.config.id];
    },
    ask: async (id, message) => {
      if (state.askFails) throw new Error('refused');
      asked.push(`${id}:${message}`);
      return { delivered: state.delivered };
    },
    stop: async (id, reason) => {
      if (state.stopFails) throw new Error('would not stop');
      stopped.push({ id, reason });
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
      actions.push(action);
    },
    journal: { record: type => journal.push(type) },
    nowMs: () => state.now,
  };
  const boot = () => new WardenDoneCheck(ports);
  let check = boot();
  return {
    state,
    asked,
    stopped,
    told,
    actions,
    journal,
    factReads,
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

describe('the done check, case 5: a ferret that finished and never said so', () => {
  it('should ask once, wait ten minutes, then stop it and tell its lead once', async () => {
    // Arrange
    const w = world();

    // Act
    await w.look();
    const askedAfterFirst = [...w.asked];
    w.advance(DONE_REPLY_MS - MIN);
    await w.look();
    const stoppedEarly = [...w.stopped];
    w.advance(MIN);
    await w.look();
    await w.look();
    w.advance(30 * MIN);
    await w.look();

    // Assert: one question, one stop with its reason, one word to the lead
    should(askedAfterFirst).eql([`f1:${DONE_ASK_MESSAGE}`]);
    should(w.asked).have.length(1);
    should(stoppedEarly).eql([]);
    should(w.stopped).eql([{ id: 'f1', reason: 'done: its PR #12 is merged, no reply in 10 min' }]);
    should(w.told).have.length(1);
    should(w.told[0]).containDeep({
      sessionId: 'f1',
      cause: { kind: 'finished', review: false, fact: 'its PR #12 is merged' },
    });
    should(w.actions.map(action => `${action.action}:${action.outcome}:${action.by}:${action.actor}`)).eql([
      'nudge:done:warden:auto',
      'stop:done:warden:auto',
    ]);
    should(w.state.memory.f1?.[3]).equal('told');
  });

  it('should stop a ferret whose task is closed the same way', async () => {
    // Arrange
    const w = world({ facts: { f1: done({ task: { id: 'F1', category: 'closed', prs: [], reviewLinked: false } }) } });

    // Act
    await w.look();
    w.advance(DONE_REPLY_MS);
    await w.look();

    // Assert
    should(w.stopped).eql([{ id: 'f1', reason: 'done: its task is closed, no reply in 10 min' }]);
  });

  it('should cancel the episode when the ferret replies, and never ask or stop it for that fact again', async () => {
    // Arrange
    const w = world();
    await w.look();

    // Act: it answers (a new turn ends later), then sits idle for an hour
    w.advance(3 * MIN);
    w.state.facts.f1 = done({ idleSince: isoFromMs(w.state.now - MIN) });
    w.state.sessions = [view('f1', { at: w.state.now - MIN })];
    await w.look();
    w.advance(60 * MIN);
    w.state.facts.f1 = done({ idleSince: isoFromMs(w.state.now - 59 * MIN) });
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopped).eql([]);
    should(w.told).eql([]);
    should(w.state.memory.f1?.[3]).equal('answered');
  });

  it('should cancel the episode when the ferret is working again', async () => {
    // Arrange
    const w = world();
    await w.look();

    // Act
    w.advance(DONE_REPLY_MS + MIN);
    w.state.facts.f1 = done({ state: 'working', idleSince: undefined });
    await w.look();

    // Assert
    should(w.stopped).eql([]);
    should(w.state.memory.f1?.[3]).equal('answered');
  });

  it('should not ask a second time after a daemon restart in the middle of the episode, and still stop at ten minutes', async () => {
    // Arrange
    const w = world();
    await w.look();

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
    // Arrange: the record says the question was about to be typed
    const w = world();
    await w.look();
    w.state.memory = {
      f1: ['done', 'L1', 'F1:pr:12', 'asking', String(IDLE_AT), String(START), '0', 'its PR #12 is merged'],
    };
    w.restart();

    // Act
    w.advance(30 * MIN);
    await w.look();

    // Assert
    should(w.asked).have.length(1);
    should(w.stopped).eql([]);
    should(w.state.memory.f1?.[3]).equal('answered');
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
    should(w.stopped).eql([]);
    should(w.actions).have.length(1);
    should(w.state.memory.f1?.[3]).equal('answered');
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
    should(w.stopped).eql([]);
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
    should(w.told.length).equal(3);
    should(w.state.memory.f1?.[3]).equal('told');
  });

  it('should retry a stop that did not take after a pause, and give up after two tries', async () => {
    // Arrange
    const w = world();
    w.state.stopFails = true;
    await w.look();
    w.advance(DONE_REPLY_MS);

    // Act
    await w.look();
    w.advance(MIN);
    await w.look();
    w.advance(5 * MIN);
    await w.look();
    w.advance(5 * MIN);
    await w.look();
    w.state.stopFails = false;
    w.advance(5 * MIN);
    await w.look();

    // Assert: two tries listed as failed, then the episode is left alone
    should(w.actions.filter(action => action.action === 'stop' && action.outcome === 'failed')).have.length(2);
    should(w.stopped).eql([]);
    should(w.told).eql([]);
    should(w.state.memory.f1?.[3]).equal('answered');
  });

  it('should close the episode when the ferret was stopped by someone else, and tell nobody', async () => {
    // Arrange
    const w = world();
    await w.look();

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
    should(w.stopped).eql([]);
    should(w.told).eql([]);
    should(w.state.memory).eql({});
  });

  it('should tell the lead of a stop that landed before the daemon could write it down', async () => {
    // Arrange: the record says the stop was about to be made; the ferret is now ended
    const w = world();
    w.state.memory = {
      f1: ['done', 'L1', 'F1:pr:12', 'stopping', String(IDLE_AT), String(START), '1', 'its PR #12 is merged'],
    };
    w.state.sessions = [{ ...view('f1'), state: { status: 'stopped' } } as WardenSessionView];

    // Act
    await w.look();

    // Assert
    should(w.told).have.length(1);
    should(w.stopped).eql([]);
  });

  it('should close the record of a ferret that is gone from the fleet', async () => {
    // Arrange
    const w = world();
    await w.look();
    w.state.sessions = [];

    // Act
    await w.look();

    // Assert
    should(w.state.memory).eql({});
  });
});

describe('the done check, case 6: a reviewer that never stops', () => {
  it('should stop a reviewer whose task is in Review with the review linked, with no question, and tell the lead once', async () => {
    // Arrange
    const w = world({ facts: { f1: reviewer() } });

    // Act
    await w.look();
    await w.look();
    w.advance(30 * MIN);
    await w.look();

    // Assert
    should(w.asked).eql([]);
    should(w.stopped).have.length(1);
    should(w.stopped[0]?.reason).containEql('review in');
    should(w.told).have.length(1);
    should(w.told[0]).containDeep({ sessionId: 'f1', cause: { kind: 'finished', review: true } });
  });

  it('should start a failed review stop over, and tell nobody for it', async () => {
    // Arrange
    const w = world({ facts: { f1: reviewer() } });
    w.state.stopFails = true;

    // Act
    await w.look();
    w.state.stopFails = false;
    w.advance(6 * MIN);
    await w.look();

    // Assert
    should(w.actions.map(action => `${action.action}:${action.outcome}`)).eql(['stop:failed', 'stop:done']);
    should(w.told).have.length(1);
  });
});

describe('what the done check never touches', () => {
  const never: readonly (readonly [string, DoneFerret | undefined])[] = [
    ['a ferret the owner started (interactive)', done({ mode: 'interactive' })],
    ['a lead with a live helper', done({ liveHelpers: 2 })],
    ['a screen a person holds', done({ held: 'someone has a terminal of it open' })],
    ['a ferret that declared long work', done({ workingUntil: isoFromMs(START + 4 * 60 * MIN) })],
    ['a ferret that declared a wait', done({ waiting: true })],
    ['a ferret with an unread or queued message', done({ pending: 'some' })],
    ['a ferret whose messages could not be read', done({ pending: 'unknown' })],
    [
      'a ferret whose task still has an open PR',
      done({ task: { id: 'F1', category: 'review', prs: [{ number: 12, state: 'open' }], reviewLinked: false } }),
    ],
    ['a ferret with no task', done({ task: undefined })],
    ['a ferret whose facts could not be read', undefined],
    [
      'a reviewer without the review linked',
      {
        ...reviewer(),
        task: { id: 'F2', category: 'review', prs: [{ number: 13, state: 'open' }], reviewLinked: false },
      },
    ],
  ];
  for (const [name, facts] of never) {
    it(`should leave ${name} untouched, however long it idles`, async () => {
      // Arrange
      const w = world({ facts: { f1: facts } });

      // Act
      await w.look();
      w.advance(2 * 60 * MIN);
      await w.look();

      // Assert
      should(w.asked).eql([]);
      should(w.stopped).eql([]);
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
      should(w.stopped).eql([]);
    }
  });

  it('should not act when the facts no longer hold on the live read right before the act', async () => {
    // Arrange: the look sees a finished ferret; the read before the question finds a person on it
    const w = world();
    w.state.factsQueue = [done(), done({ held: 'someone has a terminal of it open' })];

    // Act
    await w.look();

    // Assert
    should(w.asked).eql([]);
    should(w.state.memory).eql({});
    should(w.journal).containEql('fleet.warden_done_held');
  });

  it('should keep a question already asked when the live read before the stop finds a hold, and stop once it lets go', async () => {
    // Arrange
    const w = world();
    await w.look();
    w.advance(DONE_REPLY_MS);
    w.state.factsQueue = [done(), done({ pending: 'some' })];

    // Act
    await w.look();
    const stoppedHeld = [...w.stopped];
    w.advance(6 * MIN);
    await w.look();

    // Assert
    should(stoppedHeld).eql([]);
    should(w.stopped).have.length(1);
    should(w.asked).have.length(1);
  });

  it('should not stop a review that no longer holds on the live read, and should start it over', async () => {
    // Arrange
    const w = world({ facts: { f1: reviewer() } });
    w.state.factsQueue = [reviewer(), undefined];

    // Act
    await w.look();

    // Assert
    should(w.stopped).eql([]);
    should(w.state.memory).eql({});
  });

  it('should not act on a ferret launched again since the episode began', async () => {
    // Arrange
    const w = world();
    await w.look();
    w.advance(DONE_REPLY_MS);

    // Act: it was revived (a new launch) and sits idle with the same task
    w.state.facts.f1 = done({ launch: 'L2' });
    await w.look();

    // Assert: the old episode is dropped, so the new launch is asked afresh, never stopped for the old question
    should(w.stopped).eql([]);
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

  it('should journal one ferret that fails and carry on with the others', async () => {
    // Arrange
    const w = world({ sessions: [view('f1'), view('f2')], facts: { f2: { ...done(), sessionId: 'f2' } } });
    const facts = w.state.facts;
    Object.defineProperty(w.state.facts, 'f1', {
      get: () => {
        throw new Error('boom');
      },
    });

    // Act
    await w.look();

    // Assert
    should(Object.keys(facts)).containEql('f2');
    should(w.asked).eql([`f2:${DONE_ASK_MESSAGE}`]);
    should(w.journal).containEql('fleet.warden_done_failed');
  });
});
