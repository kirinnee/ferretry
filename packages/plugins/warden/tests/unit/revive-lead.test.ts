import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import {
  EMPTY_REVIVE_STATE,
  type LeadOutcome,
  type LeadRequest,
  type ReviveEvent,
  type ReviveState,
  type RebootRead,
  type WardenConfig,
  type WardenMoveAttempt,
  type WardenResumeOutcome,
  WardenReviveService,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';

/** The lead hears what became of a ferret that died: revived, or the real reason it was left. */

const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

const config = (
  revive: Partial<WardenConfig['revive']> = {},
  rest: Partial<Pick<WardenConfig, 'enabled' | 'mayActAlone'>> = {},
): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  ...rest,
  revive: { ...DEFAULT_WARDEN_CONFIG.revive, ...revive },
});

const view = (
  id: string,
  overrides: { status?: string; finishedAt?: string; parent?: string; agent?: string } = {},
): WardenSessionView =>
  ({
    config: {
      id,
      mode: 'auto',
      ...(overrides.agent === undefined ? {} : { agent: overrides.agent }),
      ...(overrides.parent === undefined ? {} : { parent: overrides.parent }),
    },
    state: { status: overrides.status ?? 'failed', finishedAt: overrides.finishedAt ?? ago(60) },
    hasLiveMonitor: false,
  }) as WardenSessionView;

const gone = (time = ago(60)): ReviveEvent => ({
  type: 'session.exited',
  time,
  data: { status: 'failed', pane: 'gone', exitCode: null },
});
const crashed = (time = ago(60)): ReviveEvent => ({
  type: 'session.exited',
  time,
  data: { status: 'failed', exitCode: 2 },
});

function harness(
  events: Record<string, readonly ReviveEvent[]>,
  options: {
    resume?: WardenResumeOutcome;
    autoResume?: boolean | undefined;
    withLead?: boolean;
    moveLogin?: () => Promise<WardenMoveAttempt>;
    /** The ferret's cause record as the Ferrets read answers it; absent: the service has no cause read at all. */
    causes?: () => RebootRead;
    /** Records what the notice of ferrets left stopped is told; absent: the service has none. */
    leftList?: boolean | 'fails';
  } = {},
) {
  const told: LeadRequest[] = [];
  const listed: string[] = [];
  const owner: { kind: string }[] = [];
  const reconciled: string[][] = [];
  const resumed: string[] = [];
  const service = new WardenReviveService({
    events: { read: async id => events[id] ?? [], emit: async () => {} },
    resume: async id => {
      resumed.push(id);
      return options.resume ?? { ok: true };
    },
    tmuxReady: async () => true,
    autoResume: async () => ('autoResume' in options ? options.autoResume : true),
    sleep: async () => {},
    notifyOwner: async notice => {
      owner.push(notice);
    },
    journal: { record: () => {} },
    ...(options.leftList !== undefined
      ? {
          leftList: {
            note: async (cause, sessionId, name, since) => {
              if (options.leftList === 'fails') throw new Error('the notice could not be written');
              listed.push(`${cause}|${sessionId}|${name}|${since}`);
            },
            reconcile: async down => {
              reconciled.push([...down].sort());
            },
          },
        }
      : {}),
    ...(options.moveLogin === undefined ? {} : { moveLogin: options.moveLogin }),
    ...(options.causes === undefined
      ? {}
      : { boot: { bootId: async () => 'boot-1', causes: async () => options.causes?.() as RebootRead } }),
    ...(options.withLead === false
      ? {}
      : {
          lead: async (request: LeadRequest): Promise<LeadOutcome> => {
            told.push(request);
            return 'lead';
          },
        }),
  });
  const run = async (
    fleet: readonly WardenSessionView[],
    revive?: ReviveState,
    settings: WardenConfig = config(),
    nowMs = NOW,
  ) => {
    const persist = async () => {};
    return await service.run({ fleet, config: settings, revive, nowMs }, persist);
  };
  return { run, told, resumed, listed, reconciled, owner };
}

const outcomeOf = (request: LeadRequest | undefined) =>
  request?.cause.kind === 'died' ? request.cause.outcome : undefined;

describe('the ferrets left stopped are listed on one notice per cause', () => {
  const named = (id: string, teammate: string, finishedAt: string): WardenSessionView => {
    const base = view(id, { finishedAt });
    return { ...base, config: { ...base.config, teammate } } as WardenSessionView;
  };

  it('should list a ferret that died too long ago, by callsign and death time, and leave it no owner card of its own', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(1200))] }, { leftList: true });

    // Act
    await h.run([named('a', 'wren', ago(1200))]);

    // Assert
    should(h.listed).eql([`too_old|a|wren|${ago(1200)}`]);
    should(h.told[0]?.ownerFallback).equal(false);
    should(h.resumed).eql([]);
  });

  it('should list a ferret left at the hourly cap, and tell the live ones that are no longer stopped to the list each sweep', async () => {
    // Arrange
    const h = harness({ a: [gone()], b: [gone()] }, { leftList: true });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(1000), attempts: 3, crashRevives: 0, recent: [ago(3000), ago(2000), ago(1000)] },
      },
    };

    // Act
    await h.run([view('a'), view('b', { status: 'running' })], previous);

    // Assert: a is listed for the cap with no callsign; only the failed one is still down
    should(h.listed).eql([`hourly_cap|a||${ago(60)}`]);
    should(h.reconciled).eql([['a']]);
  });

  const atTheCap = (id = 'a'): ReviveState => ({
    ...EMPTY_REVIVE_STATE,
    sessions: {
      [id]: { revivedAt: ago(1000), attempts: 3, crashRevives: 0, recent: [ago(3000), ago(2000), ago(1000)] },
    },
  });

  it('should give a ferret at the hourly cap the list only, not a cap notice of its own besides', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { leftList: true });

    // Act
    await h.run([view('a')], atTheCap());

    // Assert
    should(h.listed).eql([`hourly_cap|a||${ago(60)}`]);
    should(h.owner.filter(notice => notice.kind === 'cap')).eql([]);
  });

  it('should keep the cap notice of a ferret left at the hourly cap when no list exists', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    await h.run([view('a')], atTheCap());

    // Assert
    should(h.owner.filter(notice => notice.kind === 'cap')).have.length(1);
  });

  it('should give a ferret the card of its own when the list could not be written: none falls out in silence', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(1200))], b: [gone()] }, { leftList: 'fails' });

    // Act
    await h.run([view('a', { finishedAt: ago(1200) }), view('b')], atTheCap('b'));

    // Assert: the too old one keeps its owner fallback, the capped one its cap notice
    should(h.listed).eql([]);
    should(h.told.find(request => request.sessionId === 'a')?.ownerFallback).equal(undefined);
    should(h.owner.filter(notice => notice.kind === 'cap')).have.length(1);
  });

  it('should keep the owner card of a ferret left too long ago when no list exists', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(1200))] });

    // Act
    await h.run([view('a', { finishedAt: ago(1200) })]);

    // Assert
    should(h.told[0]?.ownerFallback).equal(undefined);
  });
});

describe('a revive that worked is reported', () => {
  it('should tell once, with the death as its key and a quiet owner fallback', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(60))] });

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.resumed).eql(['a']);
    should(h.told).have.length(1);
    should(h.told[0]).containEql({ sessionId: 'a', causeKey: `a@${ago(60)}` });
    should(h.told[0]).not.have.property('ownerFallback');
    should(h.told[0]?.cause).containEql({ kind: 'died', dying: 'died because its terminal disappeared' });
    should(outcomeOf(h.told[0])).eql({ status: 'revived' });
  });

  it('should not tell anyone when the Warden is off', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    await h.run([view('a')], undefined, config({}, { enabled: false }));

    // Assert
    should(h.told).have.length(0);
  });
});

describe('a ferret that died and was NOT revived: the lead hears the real reason', () => {
  const why = (told: readonly LeadRequest[]) => {
    const outcome = outcomeOf(told[0]);
    return outcome?.status === 'left' ? outcome.why : undefined;
  };

  it('should tell nobody while a ferret waits out its backoff: it is not left, it is not yet revived', async () => {
    // Arrange: revived 5 minutes ago, dead again 5 s ago, so its second wait (20 s) has not run out.
    const h = harness({ a: [gone(ago(5))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(300), attempts: 1, crashRevives: 0 } },
    };

    // Act
    await h.run([view('a', { finishedAt: ago(5) })], previous);

    // Assert
    should(h.resumed).eql([]);
    should(h.told).eql([]);
  });

  it('should say the hourly cap was reached, with how many times and the cap', async () => {
    // Arrange
    const h = harness({ a: [gone()] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(1000), attempts: 3, crashRevives: 0, recent: [ago(3000), ago(2000), ago(1000)] },
      },
    };

    // Act
    await h.run([view('a')], previous);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({ code: 'hourly_cap', times: 3, cap: 3 });
    // The owner has the cap's own notice; only a lead is told here.
    should(h.told[0]?.ownerFallback).equal(false);
  });

  it('should say the breaker is open, and until when', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(20))], b: [gone(ago(20))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
    };

    // Act: two ferrets that were revived and died again within two minutes are a storm, not one ferret's backoff.
    const result = await h.run([view('a', { finishedAt: ago(20) }), view('b', { finishedAt: ago(20) })], previous);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({ code: 'breaker_open', until: result.revive.breaker?.until });
  });

  it('should say it died too long ago', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(1200))] });

    // Act
    await h.run([view('a', { finishedAt: ago(1200) })]);

    // Assert
    should(why(h.told)).eql({ code: 'too_old' });
  });

  it('should give a ferret left while the brake is open no card of its own: the brake notice says it once for all of them', async () => {
    // Arrange
    const h = harness({ a: [gone(ago(20))], b: [gone(ago(20))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
    };

    // Act
    await h.run([view('a', { finishedAt: ago(20) }), view('b', { finishedAt: ago(20) })], previous);

    // Assert: the lead still hears each one; neither falls back to a card on the owner's list
    should(h.told).have.length(2);
    should(h.told.map(request => request.ownerFallback)).eql([false, false]);
  });

  it('should say a ferret above it was stopped', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    await h.run([view('a', { parent: 'boss' }), view('boss', { status: 'stopped' })]);

    // Assert
    should(why(h.told)).eql({ code: 'parent_stopped' });
  });

  it('should say a ferret whose move could not be asked was not started on the login it keeps dying on', async () => {
    // Arrange
    const h = harness(
      { a: [crashed()] },
      { moveLogin: async () => ({ kind: 'held', reason: 'you were already asked about moving it off work' }) },
    );
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: ago(120),
          attempts: 2,
          crashRevives: 2,
          streak: { login: 'work', times: [ago(360), ago(120)] },
          recent: [ago(360), ago(120)],
        },
      },
    };

    // Act
    await h.run([view('a', { agent: 'work' })], previous);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({
      code: 'refused',
      reason:
        'it died 3 times in a row on work, and moving it to another login could not be asked (you were already asked about moving it off work), so it was not started there',
    });
  });

  it('should say a ferret that keeps crashing was sent to another login for the owner to approve', async () => {
    // Arrange: revived twice in the last 6 minutes on `work`; this is its third crash in a row.
    const h = harness({ a: [crashed()] }, { moveLogin: async () => ({ kind: 'proposed', agent: 'home' }) });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: ago(120),
          attempts: 2,
          crashRevives: 2,
          streak: { login: 'work', times: [ago(360), ago(120)] },
          recent: [ago(360), ago(120)],
        },
      },
    };

    // Act
    await h.run([view('a', { agent: 'work' })], previous);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({
      code: 'refused',
      reason: 'it died 3 times in a row on work, so moving it to home was proposed to you',
    });
    should(h.told[0]?.cause).containEql({ dying: 'died because the agent crashed (exit 2)' });
  });

  it('should say Ferrets refused the resume, in its own words', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { resume: { ok: false, reason: 'its folder is gone' } });

    // Act
    await h.run([view('a')]);

    // Assert
    should(why(h.told)).eql({ code: 'refused', reason: 'its folder is gone' });
    should(h.told).have.length(1);
  });

  it('should say it was stopped, once, and never as a crash', async () => {
    // Arrange
    const h = harness({ a: [gone(), { type: 'session.stopped', time: ago(30), data: {} }] });

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({ code: 'stopped' });
    should(h.told[0]?.cause).containEql({ dying: 'was stopped and is not running' });
    should(h.told[0]?.causeKey).equal('a@stopped@' + ago(60));
  });

  it('should keep a ferret a person left (stopped) off the owner list: the lead may hear it, nobody else', async () => {
    // Arrange
    const h = harness({ a: [{ type: 'session.stopped', time: ago(60), data: {} }] });

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.told).have.length(1);
    should(h.told[0]?.leadOnly).equal(true);
  });

  it('should still put a held conversation on the owner list: it needs somebody', async () => {
    // Arrange
    const h = harness({
      a: [{ type: 'session.exited', time: ago(60), data: { status: 'failed', exitCode: 75 } }],
    });

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.told).have.length(1);
    should(h.told[0]?.leadOnly).equal(undefined);
  });

  it('should say another writer holds its conversation (the wrapper exited 75)', async () => {
    // Arrange
    const h = harness({
      a: [{ type: 'session.exited', time: ago(60), data: { status: 'failed', exitCode: 75 } }],
    });

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({ code: 'lease_held' });
    should(h.told[0]?.causeKey).equal('a@lease_held@' + ago(60));
  });

  it('should tell nobody about a death that has no finish time', async () => {
    // Arrange
    const h = harness({ a: [{ type: 'session.stopped', time: ago(30), data: {} }] });
    const noTime = { ...view('a'), state: { status: 'failed' } } as WardenSessionView;

    // Act
    await h.run([noTime]);

    // Assert
    should(h.told).have.length(0);
  });
});

describe('the Warden may not start it: the lead still hears that it died, and why', () => {
  it('should say auto-revive is off in warden.yaml, and start nothing', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    const result = await h.run([view('a')], undefined, config({ enabled: false }));

    // Assert
    should(h.resumed).eql([]);
    should(result.actions).eql([]);
    should(outcomeOf(h.told[0])).eql({ status: 'left', why: { code: 'revive_off' } });
    should(h.told[0]?.causeKey).equal(`a@${ago(60)}`);
  });

  it('should not read the events of every failed ferret on every sweep while it may not start anything', async () => {
    // Arrange
    let reads = 0;
    const events = {
      get a() {
        reads += 1;
        return [gone()];
      },
    };
    const h = harness(events);

    // Act
    for (const minutes of [0, 1, 4])
      await h.run([view('a')], undefined, config({ enabled: false }), NOW + minutes * 60_000);
    const quiet = reads;
    await h.run([view('a')], undefined, config({ enabled: false }), NOW + 6 * 60_000);

    // Assert
    should(quiet).equal(1);
    should(reads).equal(2);
  });

  it('should say warden.yaml does not let the Warden resume alone', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    await h.run([view('a')], undefined, {
      ...config(),
      mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: false },
    });

    // Assert
    should(outcomeOf(h.told[0])).eql({ status: 'left', why: { code: 'resume_not_allowed' } });
  });

  it('should say the machine’s Auto-resume is switched off, and also when it cannot be read', async () => {
    // Arrange
    const off = harness({ a: [gone()] }, { autoResume: false });
    const unreadable = harness({ a: [gone()] }, { autoResume: undefined });

    // Act
    await off.run([view('a')]);
    await unreadable.run([view('a')]);

    // Assert
    should(outcomeOf(off.told[0])).eql({ status: 'left', why: { code: 'switched_off' } });
    should(outcomeOf(unreadable.told[0])).eql({ status: 'left', why: { code: 'switched_off' } });
    should(off.resumed).eql([]);
  });

  it('should name the same death on every sweep, so the teller can tell it once', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { autoResume: false });

    // Act
    await h.run([view('a')]);
    await h.run([view('a')], undefined, config(), NOW + 6 * 60_000);

    // Assert
    should(h.told.map(request => request.causeKey)).eql([`a@${ago(60)}`, `a@${ago(60)}`]);
  });

  it('should read no journal and tell no one when there is no way to tell', async () => {
    // Arrange
    const h = harness({ a: [gone()] }, { autoResume: false, withLead: false });

    // Act
    const result = await h.run([view('a')]);

    // Assert
    should(result.actions).eql([]);
    should(h.told).have.length(0);
  });

  it('should tell nobody about a ferret that is not dead, or whose end was clean', async () => {
    // Arrange
    const h = harness({
      run: [gone()],
      done: [{ type: 'session.exited', time: ago(60), data: { status: 'failed', exitCode: 0 } }],
    });

    // Act
    await h.run([view('run', { status: 'running' }), view('done')], undefined, config({ enabled: false }));

    // Assert
    should(h.told).have.length(0);
  });
});

describe('a death nobody asked for (lifecycle case 15): the lead is told so, once', () => {
  const unrecorded = (told: readonly LeadRequest[]) =>
    (told[0]?.cause as { unrecorded?: true } | undefined)?.unrecorded;

  it('should mark a death whose cause record was read cleanly and holds no stop, and revive it once', async () => {
    // Arrange
    const h = harness(
      { a: [gone()] },
      { causes: () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-1' }] }) },
    );

    // Act
    await h.run([view('a')]);

    // Assert
    should(h.resumed).eql(['a']);
    should(h.told).have.length(1);
    should(unrecorded(h.told)).equal(true);
  });

  it('should not mark it when the service cannot read causes at all', async () => {
    const h = harness({ a: [gone()] });
    await h.run([view('a')]);
    should(h.told).have.length(1);
    should(unrecorded(h.told)).equal(undefined);
  });

  it('should not mark it, nor revive it, when the record is absent, damaged or unreadable: nobody can say it was nobody', async () => {
    for (const read of [
      { kind: 'absent' },
      { kind: 'damaged', causes: [{ act: 'start', bootId: 'boot-1' }], unreadable: 1 },
      { kind: 'unavailable' },
    ] as const) {
      const h = harness({ a: [gone()] }, { causes: () => read });
      await h.run([view('a')]);
      should(h.resumed).eql([]);
      should(unrecorded(h.told)).equal(undefined);
    }
  });

  it('should not mark a death whose last recorded act is a stop: someone asked for that one', async () => {
    const h = harness(
      { a: [gone()] },
      { causes: () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-1' }] }) },
    );
    await h.run([view('a')]);
    should(h.resumed).eql([]);
    should(unrecorded(h.told)).equal(undefined);
  });
});
