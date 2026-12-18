import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import {
  EMPTY_REVIVE_STATE,
  type LeadOutcome,
  type LeadRequest,
  type ReviveEvent,
  type ReviveState,
  type WardenConfig,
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
  overrides: { status?: string; finishedAt?: string; parent?: string } = {},
): WardenSessionView =>
  ({
    config: { id, mode: 'auto', ...(overrides.parent === undefined ? {} : { parent: overrides.parent }) },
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
  options: { resume?: WardenResumeOutcome; autoResume?: boolean | undefined; withLead?: boolean } = {},
) {
  const told: LeadRequest[] = [];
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
    notifyOwner: async () => {},
    journal: { record: () => {} },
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
  return { run, told, resumed };
}

const outcomeOf = (request: LeadRequest | undefined) =>
  request?.cause.kind === 'died' ? request.cause.outcome : undefined;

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

  it('should say it is inside its cooldown', async () => {
    // Arrange
    const h = harness({ a: [gone()] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(600), attempts: 1, crashRevives: 0 } },
    };

    // Act
    await h.run([view('a')], previous);

    // Assert
    should(h.resumed).eql([]);
    should(why(h.told)).eql({ code: 'cooldown' });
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
    const h = harness({ a: [gone(ago(20))] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 } },
    };

    // Act
    const result = await h.run([view('a', { finishedAt: ago(20) })], previous);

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

  it('should say a ferret above it was stopped', async () => {
    // Arrange
    const h = harness({ a: [gone()] });

    // Act
    await h.run([view('a', { parent: 'boss' }), view('boss', { status: 'stopped' })]);

    // Assert
    should(why(h.told)).eql({ code: 'parent_stopped' });
  });

  it('should say a self-crash is revived once only', async () => {
    // Arrange
    const h = harness({ a: [crashed()] });
    const previous: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(7200), attempts: 1, crashRevives: 1 } },
    };

    // Act
    await h.run([view('a')], previous);

    // Assert
    should(why(h.told)).eql({ code: 'crash_repeat' });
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
