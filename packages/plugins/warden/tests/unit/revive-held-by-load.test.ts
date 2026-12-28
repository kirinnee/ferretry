import { readFileSync } from 'node:fs';
import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenAction } from '../../daemon/lib/protocol.ts';
import {
  EMPTY_REVIVE_STATE,
  type LeadOutcome,
  type LeadRequest,
  type ReviveEvent,
  type ReviveState,
  WardenReviveService,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { CPU_ONLY_EVERY_MS, CPU_ONLY_LOOK_SLACK_MS } from '../../daemon/lib/revive-service.ts';
import { ReviveStateSchema } from '../../daemon/lib/state.ts';

/**
 * A ferret that crashed while the computer is busy is not lost: starts held by load put it off, they do not end it.
 * Only the CPU holding lets one start now and then; the time held is written down and never counts as "too old"; the
 * lead hears once when it has waited a minute, and once more if it is left after two hours.
 */

const NOW = Date.parse('2026-12-24T18:00:00.000Z');
const MINUTE = 60_000;
const at = (ms: number): number => NOW + ms;
const iso = (ms: number): string => new Date(ms).toISOString();
const DIED = iso(NOW - 60_000);
const HOUR = 60 * MINUTE;
/** What the Warden itself counts as "nobody looked": more than two of its own passes, and at least five minutes. */
const GAP_MINUTES = Math.max(5, 2 * DEFAULT_WARDEN_CONFIG.intervalMinutes) + 1;
type Held = Record<string, { busy?: number; gap?: number }>;

const view = (id: string, status = 'failed', parent?: string): WardenSessionView =>
  ({
    config: { id, mode: 'auto', ...(parent === undefined ? {} : { parent }) },
    state: { status, finishedAt: DIED },
    hasLiveMonitor: false,
  }) as WardenSessionView;

const gone = (): ReviveEvent => ({
  type: 'session.exited',
  time: DIED,
  data: { status: 'failed', pane: 'gone', exitCode: null },
});

interface Load {
  held: boolean;
  /** Only the CPU holds (memory, disk and the daemon itself are fine). */
  cpuOnly: boolean;
  /** The internet is down (a hold of its own, with the daemon up). */
  offline: boolean;
}

/** One Warden over a fleet whose ferrets turn `running` once they are resumed; the load is the test's to move. */
function world(
  ids: readonly string[],
  options: { withLead?: boolean; parentOf?: string; waveSize?: number; refuseFirst?: boolean } = {},
) {
  const attempts: string[] = [];
  const sleeps: number[] = [];
  const load: Load = { held: true, cpuOnly: false, offline: false };
  const resumed: string[] = [];
  const told: LeadRequest[] = [];
  const actions: WardenAction[] = [];
  const stopped = new Set<string>();
  let revive: ReviveState = EMPTY_REVIVE_STATE;
  const build = () =>
    new WardenReviveService({
      events: { read: async () => [gone()], emit: async () => {} },
      resume: async id => {
        attempts.push(id);
        if (options.refuseFirst === true && attempts.length === 1)
          return { ok: false, reason: 'it could not be started' };
        resumed.push(id);
        return { ok: true };
      },
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async ms => {
        sleeps.push(ms);
      },
      notifyOwner: async () => {},
      journal: { record: () => {} },
      startsHeld: () => load.held || load.offline,
      startsOffline: () => load.offline,
      startsCpuOnly: () => load.held && load.cpuOnly && !load.offline,
      startsHeldWhy: () => 'machine load holds starts',
      ...(options.withLead === false
        ? {}
        : {
            lead: async (request: LeadRequest): Promise<LeadOutcome> => {
              told.push(request);
              return 'lead';
            },
          }),
    });
  let service = build();
  const fleet = (): WardenSessionView[] => [
    ...(options.parentOf === undefined ? [] : [view(options.parentOf, 'running')]),
    ...ids.map(id =>
      view(id, stopped.has(id) ? 'stopped' : resumed.includes(id) ? 'running' : 'failed', options.parentOf),
    ),
  ];
  const look = async (ms: number, only?: readonly string[]) => {
    const result = await service.run(
      {
        fleet: fleet().filter(entry => only === undefined || only.includes(entry.config.id)),
        config: {
          ...DEFAULT_WARDEN_CONFIG,
          revive: {
            ...DEFAULT_WARDEN_CONFIG.revive,
            ...(options.waveSize === undefined ? {} : { waveSize: options.waveSize }),
          },
        },
        revive,
        nowMs: at(ms),
      },
      async (next, rows) => {
        revive = next;
        actions.push(...rows);
      },
    );
    revive = result.revive;
    actions.push(...result.actions.filter(row => !actions.includes(row)));
    return result;
  };
  return {
    load,
    resumed,
    attempts,
    sleeps,
    told,
    actions,
    stopped,
    look,
    state: () => revive,
    /** The daemon restarts: a new service, the state read back from its file. */
    restart: () => {
      revive = ReviveStateSchema.parse(JSON.parse(JSON.stringify(revive))) as ReviveState;
      service = build();
    },
  };
}

const why = (request: LeadRequest): string | undefined =>
  request.cause.kind === 'died' && request.cause.outcome.status === 'left' ? request.cause.outcome.why.code : undefined;

describe('a ferret that crashed while the computer is busy is started when the busy time is over', () => {
  it('should start a death that was held for sixteen minutes, which is older than the fifteen-minute window', async () => {
    // Arrange
    const w = world(['a']);

    // Act: held every few minutes, then the load lets go.
    for (const minute of [0, 4, 8, 12, 16]) await w.look(minute * MINUTE);
    should(w.resumed).eql([]);
    w.load.held = false;
    await w.look(17 * MINUTE);

    // Assert
    should(w.resumed).eql(['a']);
    should(w.told.filter(request => why(request) === 'too_old')).have.length(0);
  });

  it('should count a stretch the daemon was away (the machine asleep) as away, not as old', async () => {
    // Arrange
    const w = world(['a']);
    await w.look(0);

    // Act: nobody looked for longer than two passes (and over the fifteen minutes), the load is gone when it wakes.
    w.load.held = false;
    await w.look(Math.max(GAP_MINUTES, 16) * MINUTE);

    // Assert
    should(w.resumed).eql(['a']);
  });

  it('should start once, after a night asleep (eight hours), a ferret that crashed just before it', async () => {
    // Arrange
    const w = world(['a']);
    await w.look(0);

    // Act
    w.load.held = false;
    await w.look(8 * HOUR);
    await w.look(8 * HOUR + 10 * MINUTE);

    // Assert
    should(w.resumed).eql(['a']);
  });

  it('should NOT start, and tell once, a ferret that crashed before a gap of three days', async () => {
    // Arrange
    const w = world(['a'], { parentOf: 'lead' });
    await w.look(0);

    // Act
    w.load.held = false;
    await w.look(72 * HOUR);
    await w.look(72 * HOUR + 10 * MINUTE);

    // Assert
    should(w.resumed).eql([]);
    should(w.told.filter(request => why(request) === 'too_old')).have.length(1);
  });

  it('should keep two sums: busy time under its two hours, and a gap beside it that does not eat them', async () => {
    // Arrange
    const w = world(['a']);
    for (let minute = 0; minute <= 100; minute += 4) await w.look(minute * MINUTE);

    // Act: then the computer sleeps through the night and the load is gone when it wakes.
    w.load.held = false;
    await w.look(100 * MINUTE + 8 * HOUR);

    // Assert
    should(w.resumed).eql(['a']);
  });

  it('should not read an ordinary pass of its own interval as a gap', async () => {
    // Arrange
    const w = world(['a']);
    const every = DEFAULT_WARDEN_CONFIG.intervalMinutes;

    // Act
    for (let pass = 0; pass <= 6; pass += 1) await w.look(pass * every * MINUTE);

    // Assert: all of it is busy time.
    const held = (w.state() as ReviveState & { held?: Held }).held ?? {};
    const entry = Object.values(held)[0];
    should(entry?.busy ?? 0).be.above(0);
    should(entry?.gap ?? 0).equal(0);
  });

  it('should read an old state file (no held, no lastPassAt) and treat its first pass as no gap', async () => {
    // Arrange: the file the build before wrote.
    const old = ReviveStateSchema.parse({ sessions: {}, batches: [], refused: {} }) as ReviveState;
    const w = world(['a']);
    w.load.held = false;

    // Act: the first pass after the update is far from the death, with no lastPassAt to measure a gap from.
    const result = await new WardenReviveService({
      events: { read: async () => [gone()], emit: async () => {} },
      resume: async id => {
        w.resumed.push(id);
        return { ok: true };
      },
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async () => {},
      notifyOwner: async () => {},
      journal: { record: () => {} },
    }).run(
      { fleet: [view('a')], config: { ...DEFAULT_WARDEN_CONFIG }, revive: old, nowMs: at(20 * MINUTE) },
      async () => {},
    );

    // Assert: today's rule, a death twenty minutes old is too old.
    should(w.resumed).eql([]);
    should((result.revive as ReviveState & { lastPassAt?: string }).lastPassAt).equal(iso(at(20 * MINUTE)));
  });

  it('should drop the held entry once the ferret runs again, was stopped by a person, or is gone', async () => {
    // Arrange
    const w = world(['a', 'b', 'c']);
    for (const minute of [0, 3, 6]) await w.look(minute * MINUTE);
    const held = () => Object.keys((w.state() as ReviveState & { held?: Held }).held ?? {});
    should(held()).have.length(3);

    // Act: a runs again, b is stopped by a person, c is gone from the fleet.
    w.resumed.push('a');
    w.stopped.add('b');
    await w.look(9 * MINUTE, ['a', 'b']);

    // Assert
    should(held()).eql([]);
  });

  it('should keep the held time over a restart of the daemon', async () => {
    // Arrange
    const w = world(['a']);
    for (const minute of [0, 5, 10, 14]) await w.look(minute * MINUTE);

    // Act
    w.restart();
    await w.look(15 * MINUTE);
    await w.look(16 * MINUTE);
    w.load.held = false;
    await w.look(17 * MINUTE);

    // Assert
    should((w.state() as ReviveState & { held?: Record<string, number> }).held).be.an.Object();
    should(w.resumed).eql(['a']);
  });
});

describe('only the CPU holding lets one ferret start now and then', () => {
  it('should start ONE ferret, then the next two minutes later, never several at once', async () => {
    // Arrange
    const w = world(['a', 'b', 'c']);
    w.load.cpuOnly = true;

    // Act / Assert
    await w.look(0);
    should(w.resumed).have.length(1);
    await w.look(30_000);
    await w.look(60_000);
    should(w.resumed).have.length(1);
    await w.look(2 * MINUTE);
    should(w.resumed).have.length(2);
    await w.look(4 * MINUTE);
    should(w.resumed).have.length(3);
  });

  it('should start one every look when each look comes a half second before the two minutes are over', async () => {
    // Arrange: the Warden looks every two minutes to the second, and a look can be 0.2 to 0.5 s early (walk 2 saw one start every FOUR minutes)
    const w = world(['a', 'b', 'c']);
    w.load.cpuOnly = true;

    // Act
    await w.look(0);
    await w.look(119_500);
    await w.look(239_500);

    // Assert
    should(w.resumed).have.length(3);
  });

  it('should still never start two in one look, nor one within the shortened gap', async () => {
    // Arrange
    const w = world(['a', 'b']);
    w.load.cpuOnly = true;

    // Act
    await w.look(0);
    await w.look(CPU_ONLY_EVERY_MS - CPU_ONLY_LOOK_SLACK_MS - 1);

    // Assert
    should(w.resumed).have.length(1);
  });

  it('should start twenty ferrets that died at once one by one, each only once, though it takes longer than the window', async () => {
    // Arrange
    const ids = Array.from({ length: 20 }, (_, index) => `f${String(index).padStart(2, '0')}`);
    const w = world(ids);
    w.load.cpuOnly = true;

    // Act
    let most = 0;
    for (let look = 0; look <= 21; look += 1) {
      const before = w.resumed.length;
      await w.look(look * 2 * MINUTE);
      most = Math.max(most, w.resumed.length - before);
    }

    // Assert
    should(most).equal(1);
    should(new Set(w.resumed).size).equal(20);
    should(w.resumed).have.length(20);
  });

  it('should not wait a wave gap for ferrets that are skipped: nine crashed ones, one starts, the sleep is never called', async () => {
    // Arrange: waves of three, so there are three waves and only the first has a ferret that may start.
    const ids = Array.from({ length: 9 }, (_, index) => `g${String(index)}`);
    const w = world(ids, { waveSize: 3 });
    w.load.cpuOnly = true;

    // Act
    await w.look(0);

    // Assert
    should(w.resumed).have.length(1);
    should(w.sleeps).eql([]);
  });

  it('should spend no slot on a start that did not happen: the next ferret goes in the same look', async () => {
    // Arrange: the first resume is refused.
    const w = world(['a', 'b'], { refuseFirst: true });
    w.load.cpuOnly = true;

    // Act
    await w.look(0);

    // Assert
    should(w.attempts).eql(['a', 'b']);
    should(w.resumed).eql(['b']);
  });

  it('should start nothing when memory, the disk or the internet holds, whatever time passes', async () => {
    // Arrange: held, but not by the CPU alone.
    const w = world(['a']);

    // Act
    for (let minute = 0; minute <= 90; minute += 4) await w.look(minute * MINUTE);

    // Assert
    should(w.resumed).eql([]);
  });

  it('should leave a ferret a person stopped while it waited stopped', async () => {
    // Arrange
    const w = world(['a']);
    await w.look(0);
    await w.look(3 * MINUTE);

    // Act
    w.stopped.add('a');
    w.load.held = false;
    await w.look(4 * MINUTE);
    await w.look(30 * MINUTE);

    // Assert
    should(w.resumed).eql([]);
  });
});

describe('the internet is down while the daemon is up', () => {
  it('should be away time (never busy time): three hours offline, then one start when it is back, and the words name the internet', async () => {
    // Arrange
    const w = world(['a'], { parentOf: 'lead' });
    w.load.held = false;
    w.load.offline = true;

    // Act
    for (let minute = 0; minute <= 180; minute += 4) await w.look(minute * MINUTE);
    should(w.resumed).eql([]);
    w.load.offline = false;
    await w.look(184 * MINUTE);
    await w.look(188 * MINUTE);

    // Assert
    should(w.resumed).eql(['a']);
    should(w.told.filter(request => why(request) === 'internet_down')).have.length(1);
    should(w.told.filter(request => why(request) === 'machine_busy')).have.length(0);
    should(w.told.filter(request => why(request) === 'held_too_long')).have.length(0);
    const rows = w.actions.filter(row => row.detail.includes('waits because'));
    should(rows).have.length(1);
    should(rows[0]?.detail).match(/waits because the internet is down; goes on by itself\.$/u);
  });
});

describe('the lead hears of a ferret that waits, once, and of one that is left', () => {
  it('should say once after a minute that it waits because the computer is busy and goes on by itself', async () => {
    // Arrange
    const w = world(['a'], { parentOf: 'lead' });

    // Act
    await w.look(0);
    await w.look(30_000);
    should(w.told.filter(request => why(request) === 'machine_busy')).have.length(0);
    await w.look(90_000);
    w.restart();
    await w.look(150_000);
    await w.look(5 * MINUTE);

    // Assert
    should(w.told.filter(request => why(request) === 'machine_busy')).have.length(1);
    const rows = w.actions.filter(row => row.detail.includes('waits because the computer is busy'));
    should(rows).have.length(1);
    should(rows[0]?.outcome).equal('held');
    should(rows[0]?.detail).match(/^Crashed at .+, waits because the computer is busy; goes on by itself\.$/u);

    // And when the load lets go it starts again, as today: the lead hears that too.
    w.load.held = false;
    await w.look(6 * MINUTE);
    should(w.resumed).eql(['a']);
    should(w.told.some(request => request.cause.kind === 'died' && request.cause.outcome.status === 'revived')).equal(
      true,
    );
  });

  it('should leave a ferret after two hours held, say so (not "too old"), and never start it later', async () => {
    // Arrange
    const w = world(['a'], { parentOf: 'lead' });

    // Act
    for (let minute = 0; minute <= 128; minute += 4) await w.look(minute * MINUTE);
    w.load.held = false;
    await w.look(131 * MINUTE);
    await w.look(140 * MINUTE);

    // Assert
    should(w.resumed).eql([]);
    should(w.told.filter(request => why(request) === 'held_too_long')).have.length(1);
    should(w.told.filter(request => why(request) === 'too_old')).have.length(0);
  });
});

describe("the spacing is the start queue's own", () => {
  it('should be the same two minutes the start queue of Ferrets lets one ferret through a CPU-only hold', () => {
    // The Warden may not import Ferrets' source, so the number is read as text and tied here.
    const queue = readFileSync(
      new URL('../../../../core/ferrets/daemon/lib/ferrets/start-queue-tick.ts', import.meta.url),
      'utf8',
    );
    const declared = /export const CPU_ONLY_EVERY_MS = (\d+) \* 60_000;/u.exec(queue);
    should(declared?.[1]).equal(String(CPU_ONLY_EVERY_MS / MINUTE));
  });
});
