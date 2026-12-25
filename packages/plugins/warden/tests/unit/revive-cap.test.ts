import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import {
  EMPTY_REVIVE_STATE,
  planRevives,
  restartsAfter,
  revivesAfter,
  type ReviveEvent,
  type ReviveState,
  type ReviveSubject,
  type WardenReviveNotice,
  WardenReviveService,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';

// Everything here runs on a virtual clock: `at` is the instant of a sweep, never a real wait.
const T0 = Date.parse('2026-10-30T12:00:00.000Z');
const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const config = (enabled = true): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  enabled,
  revive: { ...DEFAULT_WARDEN_CONFIG.revive, windowMinutes: 15 },
});

const view = (id: string, finishedAt: string): WardenSessionView =>
  ({
    config: { id, mode: 'auto' },
    state: { status: 'failed', finishedAt },
    hasLiveMonitor: false,
  }) as WardenSessionView;

const gone = (time: string): ReviveEvent => ({
  type: 'session.exited',
  time,
  data: { status: 'failed', pane: 'gone', exitCode: null },
});

interface Rig {
  readonly service: WardenReviveService;
  readonly resumed: string[];
  readonly notices: WardenReviveNotice[];
  readonly journal: { type: string; data: unknown }[];
}

const rig = (autoResume: () => boolean | undefined = () => true): Rig => {
  const resumed: string[] = [];
  const notices: WardenReviveNotice[] = [];
  const journal: { type: string; data: unknown }[] = [];
  // The one journal of deaths: a session's last terminal event is whatever the test says died last.
  const deaths = new Map<string, string>();
  const service = new WardenReviveService({
    events: {
      read: async id => [gone(deaths.get(id) ?? iso(T0))],
      emit: async () => {},
    },
    resume: async id => {
      resumed.push(id);
      return { ok: true };
    },
    tmuxReady: async () => true,
    sleep: async () => {},
    notifyOwner: async notice => {
      notices.push(notice);
    },
    autoResume: async () => autoResume(),
    journal: { record: (type, data) => journal.push({ type, data }) },
  });
  // Teach the rig when a ferret died, through the one event the revive reads.
  const original = service.run.bind(service);
  service.run = async (input, persist) => {
    for (const entry of input.fleet) deaths.set(entry.config.id, entry.state.finishedAt as string);
    return await original(input, persist);
  };
  return { service, resumed, notices, journal };
};

const sweep = async (r: Rig, id: string, at: number, state: ReviveState | undefined, cfg = config()) =>
  await r.service.run({ fleet: [view(id, iso(at - 30_000))], config: cfg, revive: state, nowMs: at }, async () => {});

describe('automatic revive obeys the machine auto-resume switch', () => {
  it('should revive nothing while auto-resume is off, and say nothing', async () => {
    // Arrange
    const r = rig(() => false);

    // Act
    const result = await sweep(r, 'a', T0, undefined);

    // Assert
    should(r.resumed).deepEqual([]);
    should(result.actions).deepEqual([]);
    should(r.notices).deepEqual([]);
    should(result.revive).equal(EMPTY_REVIVE_STATE);
  });

  it('should treat a switch that cannot be read as off (fail closed)', async () => {
    // Arrange
    const r = rig(() => undefined);

    // Act
    await sweep(r, 'a', T0, undefined);

    // Assert
    should(r.resumed).deepEqual([]);
  });

  it('should revive again once the switch is back on', async () => {
    // Arrange
    let on = false;
    const r = rig(() => on);
    await sweep(r, 'a', T0, undefined);
    on = true;

    // Act
    await sweep(r, 'a', T0 + MINUTE, undefined);

    // Assert
    should(r.resumed).deepEqual(['a']);
  });
});

describe('revive at most three times per rolling hour', () => {
  const subject = (id: string, diedAt: string): ReviveSubject => ({
    id,
    mode: 'auto',
    cause: { kind: 'terminal_gone' },
    diedAt,
  });
  const recent = (...minutesAgo: number[]): ReviveState => ({
    ...EMPTY_REVIVE_STATE,
    sessions: {
      a: {
        revivedAt: iso(T0 - Math.min(...minutesAgo) * MINUTE),
        attempts: minutesAgo.length,
        crashRevives: 0,
        recent: minutesAgo.map(minutes => iso(T0 - minutes * MINUTE)),
      },
    },
  });

  it('should refuse the 4th death inside the hour, naming the cap', () => {
    // Act
    const plan = planRevives(
      [subject('a', iso(T0 - 30_000))],
      [{ id: 'a', status: 'failed' }],
      recent(50, 25, 5),
      T0,
      config().revive,
    );

    // Assert
    should(plan.waves).deepEqual([]);
    should(plan.refused.map(entry => entry.why)).deepEqual(['hourly_cap']);
  });

  it('should count only revives inside the rolling hour', () => {
    // Act: the oldest of the three is 61 minutes ago, so only two count.
    const plan = planRevives(
      [subject('a', iso(T0 - 30_000))],
      [{ id: 'a', status: 'failed' }],
      recent(61, 25, 5),
      T0,
      config().revive,
    );

    // Assert
    should(plan.refused).deepEqual([]);
    should(plan.waves.flat().map(entry => entry.id)).deepEqual(['a']);
  });

  it('should count the cap per ferret', () => {
    // Act
    const plan = planRevives(
      [subject('b', iso(T0 - 30_000))],
      [{ id: 'b', status: 'failed' }],
      recent(50, 25, 5),
      T0,
      config().revive,
    );

    // Assert
    should(plan.refused).deepEqual([]);
  });

  it('should leave the 4th death dead with one sentence, and not repeat it on the next death', async () => {
    // Arrange: three revives already inside the hour (5, 25 and 50 minutes ago).
    const r = rig();

    // Act
    const fourth = await sweep(r, 'a', T0, recent(50, 25, 5));
    const fifth = await sweep(r, 'a', T0 + MINUTE, fourth.revive);

    // Assert: nothing started; exactly one notice, a single sentence, no agenda item per death.
    should(r.resumed).deepEqual([]);
    should(fourth.actions).deepEqual([]);
    should(fifth.actions).deepEqual([]);
    should(r.notices).have.length(1);
    should(r.notices[0]?.sessionId).equal('a');
    should(r.notices[0]).containEql({ kind: 'cap', times: 3 });
    should(r.journal.filter(entry => entry.type === 'fleet.warden_revive_refused')).have.length(2);
  });

  it('should revive again once the hour has rolled past the oldest of the three', async () => {
    // Arrange
    const r = rig();
    const capped = await sweep(r, 'a', T0, recent(50, 25, 5));

    // Act: 11 minutes later they were 61, 36 and 16 minutes ago, so two count.
    const later = await sweep(r, 'a', T0 + 11 * MINUTE, capped.revive);

    // Assert
    should(r.resumed).deepEqual(['a']);
    should([...later.revived]).deepEqual(['a']);
    should(later.revive.sessions.a?.recent).have.length(3);
  });

  it('should record each revive, and keep only the last hour of them', async () => {
    // Arrange: one revive 90 minutes ago, one 20 minutes ago.
    const r = rig();

    // Act
    const result = await sweep(r, 'a', T0, recent(90, 20));

    // Assert
    should(result.revive.sessions.a?.recent).deepEqual([iso(T0 - 20 * MINUTE), iso(T0)]);
  });

  it('should leave a death alone that is still waiting out its backoff, with no cap notice', async () => {
    // Arrange: one revive 5 minutes ago and a death 5 s ago: its second wait is 20 s, so it is not yet due.
    const r = rig();

    // Act
    await r.service.run(
      { fleet: [view('a', iso(T0 - 5_000))], config: config(), revive: recent(5), nowMs: T0 },
      async () => {},
    );

    // Assert
    should(r.resumed).deepEqual([]);
    should(r.notices).deepEqual([]);
  });
});

describe('starts after a computer restart have their own cap of six an hour', () => {
  const after = (id: string, diedAt: string): ReviveSubject => ({
    id,
    mode: 'auto',
    cause: { kind: 'reboot' },
    diedAt,
  });
  const crash = (id: string, diedAt: string): ReviveSubject => ({
    id,
    mode: 'auto',
    cause: { kind: 'terminal_gone' },
    diedAt,
  });
  const history = (crashes: readonly number[], restarts: readonly number[]): ReviveState => ({
    ...EMPTY_REVIVE_STATE,
    sessions: {
      a: {
        revivedAt: iso(T0 - Math.min(...crashes, ...restarts, 59) * MINUTE),
        attempts: crashes.length + restarts.length,
        crashRevives: 0,
        recent: crashes.map(minutes => iso(T0 - minutes * MINUTE)),
        ...(restarts.length === 0 ? {} : { restarts: restarts.map(minutes => iso(T0 - minutes * MINUTE)) }),
      },
    },
  });
  const planned = (subject: ReviveSubject, state: ReviveState) =>
    planRevives([subject], [{ id: subject.id, status: 'failed' }], state, T0, config().revive);

  it('should start a ferret again after six restarts in the hour have come back five times, and leave the seventh down', () => {
    // Arrange
    const five = history([], [55, 45, 35, 25, 15]);
    const six = history([], [55, 45, 35, 25, 15, 5]);

    // Act
    const sixth = planned(after('a', iso(T0 - 30_000)), five);
    const seventh = planned(after('a', iso(T0 - 30_000)), six);

    // Assert
    should(sixth.refused).deepEqual([]);
    should(seventh.refused.map(entry => entry.why)).deepEqual(['hourly_cap']);
  });

  it('should count three crashes and three restarts apart', () => {
    // Arrange: three crash revives and three restart starts inside the hour
    const mixed = history([50, 25, 5], [40, 20, 10]);

    // Act
    const restart = planned(after('a', iso(T0 - 30_000)), mixed);
    const crashed = planned(crash('a', iso(T0 - 30_000)), mixed);

    // Assert: the restart still has three to go; the crash is at its cap of three
    should(restart.refused).deepEqual([]);
    should(crashed.refused.map(entry => entry.why)).deepEqual(['hourly_cap']);
  });

  it('should bring a real crash back after restarts that each came 30 s after the last start', () => {
    // Arrange: four restart starts 10 minutes apart, each ferret dead 30 s after its last start, built the way the service builds the lists
    let record: ReviveState['sessions'][string] | undefined;
    for (let step = 0; step < 4; step += 1) {
      const nowMs = T0 - (4 - step) * 10 * MINUTE;
      const diedAt = record === undefined ? iso(nowMs - 30_000) : iso(Date.parse(record.revivedAt) + 30_000);
      const restart = after('a', diedAt);
      record = {
        revivedAt: iso(nowMs),
        attempts: step + 1,
        crashRevives: 0,
        recent: revivesAfter(record, restart, nowMs, iso(nowMs)),
        restarts: restartsAfter(record, restart, nowMs, iso(nowMs)),
      };
    }

    // Act
    const crashed = planned(crash('a', iso(T0 - 30_000)), {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: record as NonNullable<typeof record> },
    });

    // Assert: no crash on the crash list, so the one real crash is back
    should(crashed.refused).deepEqual([]);
    should(crashed.waves.flat().map(entry => entry.id)).deepEqual(['a']);
  });

  it('should not let six restarts block a crash revive, and count only the restarts inside the hour', () => {
    // Act
    const crashed = planned(crash('a', iso(T0 - 30_000)), history([], [55, 45, 35, 25, 15, 5]));
    const rolled = planned(after('a', iso(T0 - 30_000)), history([], [61, 45, 35, 25, 15, 5]));

    // Assert
    should(crashed.refused).deepEqual([]);
    should(rolled.refused).deepEqual([]);
  });
});

describe('the cap notice is once per ferret per hour, even across a revive', () => {
  it('should keep when the owner was told, through a revive that rewrites the ferret’s record', async () => {
    // Arrange: capped at T0 (one notice); 11 minutes on the oldest revive has rolled out of the hour, so it is revived.
    // Act below: that revive is the one that rebuilds the record.
    const r = rig();
    const recent: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: iso(T0 - 5 * MINUTE),
          attempts: 3,
          crashRevives: 0,
          recent: [50, 25, 5].map(minutes => iso(T0 - minutes * MINUTE)),
        },
      },
    };
    const capped = await sweep(r, 'a', T0, recent);
    const revived = await sweep(r, 'a', T0 + 11 * MINUTE, capped.revive);

    // Assert: the revive rewrote the ferret's record, and the notice time is still in it, so a later cap inside that
    // hour finds it and says nothing again.
    should(r.resumed).deepEqual(['a']);
    should(revived.revive.sessions.a?.capNoticedAt).equal(iso(T0));
    should(r.notices).have.length(1);
  });
});

describe('a death while auto-resume was off is not revived when it is switched on', () => {
  const diedAt = iso(T0 - 30_000);
  const old = [view('a', diedAt)];

  it('should remember the switch was off, once, and revive nothing', async () => {
    // Arrange
    const r = rig(() => false);
    const written: ReviveState[] = [];

    // Act
    await r.service.run({ fleet: old, config: config(), revive: undefined, nowMs: T0 }, async state => {
      written.push(state);
    });

    // Assert
    should(r.resumed).deepEqual([]);
    should(written.map(state => state.offSince)).deepEqual([iso(T0)]);
  });

  it('should journal the switch going off once, and going on again, so the gap is traceable', async () => {
    // Arrange
    let on = false;
    const r = rig(() => on);
    let stored: ReviveState | undefined;
    const keep = async (state: ReviveState): Promise<void> => {
      stored = state;
    };

    // Act: three sweeps while off, then on.
    for (const at of [T0, T0 + MINUTE, T0 + 2 * MINUTE])
      await r.service.run({ fleet: old, config: config(), revive: stored, nowMs: at }, keep);
    on = true;
    await r.service.run({ fleet: old, config: config(), revive: stored, nowMs: T0 + 3 * MINUTE }, keep);

    // Assert
    should(r.journal).deepEqual([
      { type: 'fleet.warden_revive_switched_off', data: { since: iso(T0) } },
      { type: 'fleet.warden_revive_switched_on', data: { offSince: iso(T0), armedAt: iso(T0 + 3 * MINUTE) } },
    ]);
  });

  it('should journal nothing when the switch merely cannot be read', async () => {
    // Arrange
    const r = rig(() => undefined);

    // Act
    await r.service.run({ fleet: old, config: config(), revive: undefined, nowMs: T0 }, async () => {});

    // Assert
    should(r.journal).deepEqual([]);
  });

  it('should not record the switch as off when it merely cannot be read', async () => {
    // Arrange
    const r = rig(() => undefined);
    const written: ReviveState[] = [];

    // Act
    await r.service.run({ fleet: old, config: config(), revive: undefined, nowMs: T0 }, async state => {
      written.push(state);
    });

    // Assert
    should(written).deepEqual([]);
  });

  it('should leave a death older than the switch-on alone, and revive one that happens after it', async () => {
    // Arrange: off at T0, with a ferret already dead.
    let on = false;
    const r = rig(() => on);
    let stored: ReviveState | undefined;
    const keep = async (state: ReviveState): Promise<void> => {
      stored = state;
    };
    await r.service.run({ fleet: old, config: config(), revive: stored, nowMs: T0 }, keep);
    on = true;

    // Act: switched on a minute later; the same old death is still inside the window.
    const switchedOn = await r.service.run({ fleet: old, config: config(), revive: stored, nowMs: T0 + MINUTE }, keep);
    const later = await r.service.run(
      { fleet: [view('a', iso(T0 + 2 * MINUTE - 30_000))], config: config(), revive: stored, nowMs: T0 + 2 * MINUTE },
      keep,
    );

    // Assert
    should(switchedOn.revived.size).equal(0);
    should(switchedOn.revive.armedAt).equal(iso(T0 + MINUTE));
    should(switchedOn.revive.offSince).equal(undefined);
    should(r.resumed).deepEqual(['a']);
    should([...later.revived]).deepEqual(['a']);
  });

  it('should still revive a death that happened while the switch was never off', async () => {
    // Act
    const r = rig();
    await r.service.run({ fleet: old, config: config(), revive: undefined, nowMs: T0 }, async () => {});

    // Assert
    should(r.resumed).deepEqual(['a']);
  });
});
