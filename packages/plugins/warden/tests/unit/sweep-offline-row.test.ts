import { describe, it } from 'bun:test';
import should from 'should';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { EMPTY_REVIVE_STATE } from '../../daemon/lib/revive.ts';
import { type ReviveEvent, WardenReviveService, type WardenRevivePorts } from '../../daemon/lib/index.ts';
import type { RebootRead } from '../../daemon/lib/reboot.ts';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { fakeKernel } from '../support/kernel.ts';
import { at, enabled, harness, NOW, session } from './sweep-harness.ts';

/**
 * The internet is away after a restart (or a crash): the sweep does not run the revive pass, so the row "waits because the
 * internet is down" came from nowhere. These rows go THROUGH THE SWEEP over the real Connectivity: one row for each ferret that
 * waits, still one after more rounds, and nothing else (no start, no question, no word to a lead or the owner, no cooldown).
 */

const MINUTE = 60_000;
const gone: ReviveEvent = {
  type: 'session.exited',
  time: new Date(NOW - MINUTE).toISOString(),
  data: { status: 'failed', pane: 'gone', exitCode: null },
};

/** The REAL Connectivity over a fake network and clock, wired as 070-sweep wires it. */
function net() {
  const w = { up: true, now: NOW };
  const c = new Connectivity({
    probe: async () => (w.up ? 'answered' : 'failed'),
    hosts: ['a', 'b'],
    nowMs: () => w.now,
    after: () => () => undefined,
    store: { read: async () => [], update: async change => change([]) },
    journal: () => undefined,
    armed: () => true,
  });
  return {
    w,
    c,
    ports: {
      offline: async (fresh?: true) => await (fresh === true ? c.offlineFresh() : c.offlineNow()),
      offlineKnown: () => c.offlineKnown(),
    },
  };
}

const allowed = (over: Partial<WardenConfig> = {}): WardenConfig => {
  const config = enabled();
  return {
    ...config,
    mayActAlone: { ...config.mayActAlone, resume: true },
    ...over,
  } as WardenConfig;
};

/** What the ferret's own cause record says: it ran under boot-1 and its last act was a start (so a later boot is a restart). */
const ranUnder = (bootId: string): RebootRead => ({
  kind: 'read',
  causes: [{ act: 'start', bootId, at: new Date(NOW - 5 * MINUTE).toISOString() }],
});

async function world(
  options: {
    readonly ids?: readonly string[];
    /** The ferrets are owed to the boot pass (the core handed them over after a restart of the computer). */
    readonly ledger?: boolean;
    /** When the ledger gets the ferrets: at the start (default), only when the test says so, or never. */
    readonly handoff?: 'start' | 'later' | 'never';
    readonly restarted?: boolean;
    /** How many minutes ago the ferrets ended (default 1). */
    readonly endedAgo?: number;
    readonly causes?: () => RebootRead;
    readonly events?: readonly ReviveEvent[];
    readonly config?: WardenConfig;
    readonly switched?: boolean;
    readonly state?: unknown;
    readonly readEvents?: () => Promise<readonly ReviveEvent[]>;
  } = {},
) {
  const n = net();
  n.w.up = false;
  await n.c.retest();
  const resumed: string[] = [];
  const told: string[] = [];
  // The service's own view of the link, apart from the sweep's: a test can make it hold starts while the sweep is online.
  const force = { held: false };
  const running = new Set<string>();
  const ids = options.ids ?? ['s1', 's2'];
  const bootView = (id: string): WardenSessionView =>
    ({
      config: { id, mode: 'auto', agent: 'work' },
      state: { status: running.has(id) ? 'running' : 'failed', finishedAt: at(-1) },
      hasLiveMonitor: false,
    }) as WardenSessionView;
  const kernel = options.ledger === true ? fakeKernel({ start: at(0) }) : undefined;
  const recovery = kernel === undefined ? undefined : new StateBootRecovery(kernel.kernel.state, kernel.clock);
  const ports: WardenRevivePorts = {
    events: { read: options.readEvents ?? (async () => [...(options.events ?? [gone])]), emit: async () => undefined },
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => (options.causes ?? (() => ranUnder(options.restarted === false ? 'boot-2' : 'boot-1')))(),
    },
    ...(recovery === undefined
      ? {}
      : { recovery, current: async (id: string) => (ids.includes(id) ? bootView(id) : 'gone') }),
    resume: async id => {
      resumed.push(id);
      running.add(id);
      return { ok: true as const };
    },
    startsHeld: () => n.c.offlineKnown() || force.held,
    startsOffline: () => n.c.offlineKnown() || force.held,
    tmuxReady: async () => true,
    autoResume: async () => options.switched ?? true,
    sleep: async () => undefined,
    spendHeld: async () => undefined,
    ownerHold: async () => undefined,
    notifyOwner: async () => {
      told.push('owner');
    },
    lead: async () => {
      told.push('lead');
      return 'pending';
    },
    journal: { record: () => undefined },
  };
  const handOver = async () => {
    for (const id of ids)
      await recovery?.take(
        { ask: 'runtime', ferret: ferretId(id), harness: 'claude-code', runtime: 'work' },
        true,
        at(0),
        'boot-2',
      );
  };
  if ((options.handoff ?? 'start') === 'start') await handOver();
  const subject = harness({
    config: options.config ?? allowed(),
    now: () => n.w.now,
    ...n.ports,
    ...(options.state === undefined ? {} : { state: options.state }),
    unobservedRevive: new WardenReviveService(ports),
    fleet: ids.map(id => session({ id, status: 'failed', state: { finishedAt: at(-(options.endedAgo ?? 1)) } })),
  });
  const rounds = async (count: number) => {
    for (let i = 0; i < count; i++) {
      n.w.now += 2 * MINUTE;
      await subject.service.run({ force: false });
    }
  };
  const waiting = () =>
    (subject.state().actions ?? []).filter(action => action.detail.includes('waits because the internet is down'));
  return { n, subject, resumed, told, rounds, waiting, force, handOver };
}

describe('the waiting row, while the internet is away', () => {
  it('should write one row for each ferret after a restart, still one after three rounds, and start nothing', async () => {
    const w = await world({ ledger: true });
    await w.rounds(3);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
    should(w.waiting()[0]?.detail).startWith('Ended when the computer restarted at');
    should(w.waiting()[0]).containEql({ action: 'revive', outcome: 'held', by: 'warden' });
    should(w.resumed).eql([]);
    should(w.told).eql([]);
    // Nothing of the death itself is spent: no cooldown, no attempt, and the death's own key is not marked.
    should(w.subject.state().revive?.sessions ?? {}).eql({});
    should(
      Object.keys(w.subject.state().revive?.refused ?? {}).every(
        key => key.startsWith('offline:') || key.startsWith('busy:'),
      ),
    ).equal(true);
  });

  it('should start each ferret once when the internet comes back, and not again', async () => {
    const w = await world({ ledger: true });
    await w.rounds(2);
    should(w.resumed).eql([]);
    w.n.w.up = true;
    await w.n.c.retest();
    await w.rounds(3);
    should(w.resumed.slice().sort()).eql(['s1', 's2']);
    should(w.waiting()).have.length(2);
  });

  it('should start a crashed ferret once when the internet comes back, and not again', async () => {
    const w = await world({ restarted: false });
    await w.rounds(2);
    w.n.w.up = true;
    await w.n.c.retest();
    await w.rounds(3);
    should(w.resumed.slice().sort()).eql(['s1', 's2']);
    should(w.waiting()).have.length(2);
  });

  it('should write no row for a death of a previous boot that is not in the ledger: the ordinary pass would not start it', async () => {
    const w = await world();
    await w.rounds(2);
    should(w.waiting()).eql([]);
  });

  it('should write the same one row for a crash with no restart', async () => {
    const w = await world({ restarted: false });
    await w.rounds(3);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
    should(w.waiting()[0]?.detail).startWith('Crashed at');
    should(w.resumed).eql([]);
    should(w.told).eql([]);
  });

  it('should write no row for a ferret a person stopped, or whose end is no revive case', async () => {
    const stopped = await world({
      causes: () => ({ kind: 'read', causes: [{ act: 'stop', bootId: 'boot-1', at: at(-2) }] }),
    });
    await stopped.rounds(2);
    should(stopped.waiting()).eql([]);
    const clean = await world({
      events: [{ type: 'session.exited', time: at(-1), data: { status: 'failed', exitCode: 0 } }],
    });
    await clean.rounds(2);
    should(clean.waiting()).eql([]);
  });

  it('should write no row when the Warden may not revive, or the machine switch is off', async () => {
    const off = await world({ config: allowed({ revive: { ...DEFAULT_WARDEN_CONFIG.revive, enabled: false } }) });
    await off.rounds(2);
    should(off.waiting()).eql([]);
    const switchedOff = await world({ switched: false });
    await switchedOff.rounds(2);
    should(switchedOff.waiting()).eql([]);
  });

  it('should write NO second row when the internet is back and the pass finds the ferret held for a minute', async () => {
    const w = await world({ ledger: true });
    await w.rounds(2);
    should(w.waiting()).have.length(2);
    // The link is back for the sweep, but the service still holds starts for its own reason (the held word of the pass).
    w.n.w.up = true;
    await w.n.c.retest();
    w.force.held = true;
    await w.rounds(4);
    should(w.waiting()).have.length(2);
    should(w.resumed).eql([]);
  });

  it('should write no second row when the internet goes a second time before the ferret started', async () => {
    const w = await world({ ledger: true });
    await w.rounds(2);
    should(w.waiting()).have.length(2);
    // The link is back for one pass in which the service still holds starts (nothing started), then it goes again.
    w.n.w.up = true;
    await w.n.c.retest();
    w.force.held = true;
    await w.rounds(1);
    w.n.w.up = false;
    await w.n.c.retest();
    w.force.held = false;
    await w.rounds(3);
    should(w.waiting()).have.length(2);
    should(w.resumed).eql([]);
  });

  it('should write no row for a ferret whose attempts are used up, but one for the others', async () => {
    const state = {
      revive: {
        ...EMPTY_REVIVE_STATE,
        sessions: {
          s1: { revivedAt: at(-10), attempts: 3, crashRevives: 3, recent: [at(-30), at(-20), at(-10)] },
        },
      },
    };
    const w = await world({ restarted: false, state });
    await w.rounds(3);
    should(w.waiting().map(row => row.sessionId)).eql(['s2']);
  });

  it('should write no row for a death from before the switch was turned on', async () => {
    const w = await world({ state: { revive: { ...EMPTY_REVIVE_STATE, armedAt: at(0) } } });
    await w.rounds(2);
    should(w.waiting()).eql([]);
  });

  it('should write the row once the core has handed the ferret over, though the first round ran before it did', async () => {
    const w = await world({ ledger: true, handoff: 'later' });
    // The first round of a new daemon: the ledger does not have the ferrets yet. No row, and no mark that would hide the later one.
    await w.rounds(1);
    should(w.waiting()).eql([]);
    should(Object.keys(w.subject.state().revive?.refused ?? {})).eql([]);
    await w.handOver();
    await w.rounds(1);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
    await w.rounds(3);
    should(w.waiting()).have.length(2);
    should(w.resumed).eql([]);
  });

  it('should write the row once the end line is written, though the first round found none (or only an older stop)', async () => {
    let events: readonly ReviveEvent[] = [];
    const older: ReviveEvent = { type: 'session.exited', time: at(-30), data: { status: 'stopped' } };
    const w = await world({ restarted: false, readEvents: async () => events });
    await w.rounds(1);
    events = [older];
    await w.rounds(1);
    should(w.waiting()).eql([]);
    should(Object.keys(w.subject.state().revive?.refused ?? {})).eql([]);
    events = [older, gone];
    await w.rounds(1);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
    await w.rounds(3);
    should(w.waiting()).have.length(2);
  });

  it('should write no second row when the row came first and the ledger gets the ferret after it', async () => {
    const w = await world({ ledger: true, handoff: 'later', restarted: false });
    await w.rounds(1);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
    await w.handOver();
    await w.rounds(3);
    should(w.waiting()).have.length(2);
    should(w.resumed).eql([]);
  });

  it('should write no row, and not throw, for a ferret the ledger never gets', async () => {
    const w = await world({ ledger: true, handoff: 'never' });
    await w.rounds(3);
    should(w.waiting()).eql([]);
    should(w.resumed).eql([]);
  });

  it('should write the row once a cause record that could not be read can be read', async () => {
    let readable = false;
    const w = await world({
      restarted: false,
      causes: () => {
        if (!readable) throw new Error('cause record unreadable');
        return ranUnder('boot-2');
      },
    });
    await w.rounds(2);
    should(w.waiting()).eql([]);
    should(Object.keys(w.subject.state().revive?.refused ?? {})).eql([]);
    readable = true;
    await w.rounds(2);
    should(
      w
        .waiting()
        .map(row => row.sessionId)
        .sort(),
    ).eql(['s1', 's2']);
  });

  it('should write no row for a death too old for the revive window (and not in the ledger)', async () => {
    const w = await world({ restarted: false, endedAgo: 24 * 60 });
    await w.rounds(2);
    should(w.waiting()).eql([]);
  });

  it('should write no row, and not throw, when the events cannot be read or are empty; it tries again at the next look', async () => {
    let fail = true;
    const w = await world({
      readEvents: async () => {
        if (fail) throw new Error('events unreadable');
        return [];
      },
    });
    await w.rounds(2);
    should(w.waiting()).eql([]);
    fail = false;
    await w.rounds(2);
    should(w.waiting()).eql([]);
    should(Object.keys(w.subject.state().revive?.refused ?? {})).eql([]);
  });
});
