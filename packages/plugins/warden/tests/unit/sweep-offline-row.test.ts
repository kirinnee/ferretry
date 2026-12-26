import { describe, it } from 'bun:test';
import should from 'should';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { type ReviveEvent, WardenReviveService, type WardenRevivePorts } from '../../daemon/lib/index.ts';
import type { RebootRead } from '../../daemon/lib/reboot.ts';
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
    readonly restarted?: boolean;
    readonly causes?: () => RebootRead;
    readonly events?: readonly ReviveEvent[];
    readonly config?: WardenConfig;
    readonly switched?: boolean;
  } = {},
) {
  const n = net();
  n.w.up = false;
  await n.c.retest();
  const resumed: string[] = [];
  const told: string[] = [];
  const ports: WardenRevivePorts = {
    events: { read: async () => [...(options.events ?? [gone])], emit: async () => undefined },
    boot: {
      bootId: async () => 'boot-2',
      causes: async () => (options.causes ?? (() => ranUnder(options.restarted === false ? 'boot-2' : 'boot-1')))(),
    },
    resume: async id => {
      resumed.push(id);
      return { ok: true as const };
    },
    startsHeld: () => n.c.offlineKnown(),
    startsOffline: () => n.c.offlineKnown(),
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
  const ids = options.ids ?? ['s1', 's2'];
  const subject = harness({
    config: options.config ?? allowed(),
    now: () => n.w.now,
    ...n.ports,
    unobservedRevive: new WardenReviveService(ports),
    fleet: ids.map(id => session({ id, status: 'failed', state: { finishedAt: at(-1) } })),
  });
  const rounds = async (count: number) => {
    for (let i = 0; i < count; i++) {
      n.w.now += 2 * MINUTE;
      await subject.service.run({ force: false });
    }
  };
  const waiting = () =>
    (subject.state().actions ?? []).filter(action => action.detail.includes('waits because the internet is down'));
  return { n, subject, resumed, told, rounds, waiting };
}

describe('the waiting row, while the internet is away', () => {
  it('should write one row for each ferret after a restart, still one after three rounds, and start nothing', async () => {
    const w = await world();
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
    should(Object.keys(w.subject.state().revive?.refused ?? {}).every(key => key.startsWith('offline:'))).equal(true);
  });

  it('should start each ferret once when the internet comes back, and not again', async () => {
    const w = await world();
    await w.rounds(2);
    should(w.resumed).eql([]);
    w.n.w.up = true;
    await w.n.c.retest();
    await w.rounds(3);
    should(w.resumed.slice().sort()).eql(['s1', 's2']);
    should(w.waiting()).have.length(2);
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
});
