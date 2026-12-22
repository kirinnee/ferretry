import { describe, it } from 'bun:test';
import should from 'should';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import {
  type ReviveEvent,
  WardenAutoMoveService,
  type WardenFleetSession,
  WardenReviveService,
  type WardenRuntimeState,
} from '../../daemon/lib/index.ts';
import { gated, OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import { at, enabled, harness, NOW, session } from './sweep-harness.ts';

/**
 * Acts that used to ask the network once, at the top of a pass, and then loop: a revive wave, the move pass, a restart's ladder.
 * Each runs here over the REAL `Connectivity` (a fake network and clock), and the link goes DURING the pass.
 */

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
  const gate = { offlineNow: async () => await c.offlineNow(), offlineKnown: () => c.offlineKnown() };
  return {
    w,
    c,
    gate,
    ports: {
      offline: async (fresh?: true) => await (fresh === true ? c.offlineFresh() : c.offlineNow()),
      offlineKnown: () => c.offlineKnown(),
    },
  };
}

const allowed = (): WardenConfig => {
  const config = enabled();
  return {
    ...config,
    mayActAlone: { ...config.mayActAlone, stop: true, restart: true, resume: true, nudge: true },
  } as WardenConfig;
};

describe('a revive wave', () => {
  it('should start nothing, and charge no ferret, once the link goes during the gap before a later wave', async () => {
    const n = net();
    const resumed: string[] = [];
    const gone: ReviveEvent = {
      type: 'session.exited',
      time: new Date(NOW - 60_000).toISOString(),
      data: { status: 'failed', pane: 'gone', exitCode: null },
    };
    const service = new WardenReviveService({
      events: { read: async () => [gone], emit: async () => undefined },
      // The Warden's own resume: gated at the call, a refusal says so and charges nothing.
      resume: async id => {
        try {
          return await gated(n.gate, async () => {
            resumed.push(`${id}:${n.c.offlineKnown() ? 'OFFLINE' : 'ok'}`);
            return { ok: true as const };
          });
        } catch (error) {
          if (error instanceof OfflineRefusedError)
            return { ok: false as const, reason: error.message, offline: true as const };
          throw error;
        }
      },
      startsHeld: () => n.c.offlineKnown(),
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async ms => {
        n.w.up = false;
        n.w.now += ms;
        await n.c.retest();
      },
      notifyOwner: async () => undefined,
      journal: { record: () => undefined },
    });
    const ids = ['s1', 's2', 's3', 's4', 's5'];
    const subject = harness({
      config: enabled(),
      now: () => n.w.now,
      ...n.ports,
      unobservedRevive: service,
      fleet: ids.map(id =>
        session({ id, status: 'failed', state: { finishedAt: new Date(NOW - 60_000).toISOString() } }),
      ),
    });
    await subject.service.run({ force: false });
    should(resumed.filter(line => line.endsWith('OFFLINE'))).eql([]);
    const charged = Object.keys(subject.state().revive?.sessions ?? {});
    should(charged).have.length(resumed.length);
  });

  it('should not charge a revive the gate refused at the call (the outcome says the internet was down)', async () => {
    const n = net();
    n.w.up = false;
    await n.c.retest();
    const gone: ReviveEvent = {
      type: 'session.exited',
      time: new Date(NOW - 60_000).toISOString(),
      data: { status: 'failed', pane: 'gone', exitCode: null },
    };
    let asked = 0;
    const service = new WardenReviveService({
      events: { read: async () => [gone], emit: async () => undefined },
      resume: async () => {
        asked += 1;
        return { ok: false as const, reason: 'the internet is down', offline: true as const };
      },
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async () => undefined,
      notifyOwner: async () => undefined,
      journal: { record: () => undefined },
    });
    const subject = harness({
      config: enabled(),
      now: () => n.w.now,
      unobservedRevive: service,
      fleet: [session({ id: 's1', status: 'failed', state: { finishedAt: new Date(NOW - 60_000).toISOString() } })],
    });
    await subject.service.run({ force: false });
    should(asked).equal(1);
    should(subject.state().revive?.sessions ?? {}).eql({});
    should(subject.state().revive?.refused ?? {}).eql({});
  });
});

describe('the move pass', () => {
  it('should not resume a second ferret, nor mark its reset used, once the link went after the first', async () => {
    let down = false;
    const calls: string[] = [];
    const stored: { value: unknown } = { value: undefined };
    const gate = { offlineNow: async () => down, offlineKnown: () => down };
    const service = new WardenAutoMoveService({
      approvals: async () => ({ open: 0, rejected: false }),
      facts: async () =>
        facts({
          runtimes: [runtime('claude-a')],
          credentials: [credential('claude-a-login')],
          tools: [tool('claude', true)],
        }),
      ownerHold: async () => undefined,
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async (id: string) => {
        await gated(gate, async () => void calls.push(`move ${id}`));
      },
      propose: async () => 'raised',
      resume: async (id: string) => {
        await gated(gate, async () => {
          calls.push(`resume ${id}`);
          down = true;
        });
      },
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async () => 'claude-a-wrapper',
      ledger: {
        read: async () => stored.value,
        write: async (memory: unknown) => {
          stored.value = memory;
        },
      },
      notifyOwner: async () => undefined,
      emit: async () => undefined,
      journal: { record: () => undefined },
    } as never);
    const limited = (id: string): WardenFleetSession => {
      const view = session({ id, status: 'rate_limited', state: { quota: { resetAt: NOW - 60_000 } } } as never);
      return {
        ...view,
        config: { ...view.config, mode: 'auto', agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' },
      } as WardenFleetSession;
    };
    const subject = harness({
      config: enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true } }),
      fleet: [limited('s1'), limited('s2')],
      unobservedAutoMove: service,
      offline: async () => down,
      offlineKnown: () => down,
    });
    await subject.service.run({ force: false });
    should(calls).eql(['resume s1']);
    down = false;
    await subject.service.run({ force: false });
    should(calls).eql(['resume s1', 'resume s2']);
  });
});

describe('a restart verdict', () => {
  it('should stop and start nothing, and charge no restart, when the link goes during the ladder’s own start check', async () => {
    const n = net();
    const calls: string[] = [];
    const report =
      'Verdict: NUDGE\n\n# Warden report — s1 (teammate :s1, -)\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Recommended action:** RESTART — frozen\n- **Outcome:** done\n';
    const ports = {
      stopBaseline: async () => ({ count: 0, last: 'null' }),
      monotonicMs: () => n.w.now,
      remedies: {
        interrupt: async () => ({ pressed: true }),
        nudgeReceipt: async () => ({ delivered: true }),
        stop: async () => void calls.push('remedy-stop'),
      },
      // The link goes while the ladder checks that a start is possible: the check was asked BEFORE this.
      startCheck: async () => {
        if (n.w.up) {
          n.w.up = false;
          await n.c.retest();
        }
        return undefined;
      },
      stopped: async () => ({ state: 'stopped', cause: 'own-stop' }),
      stop: async () => {
        calls.push('stop');
        return true;
      },
      start: async () => {
        calls.push('start');
        return { kind: 'started' };
      },
      outage: () => n.gate,
      gate: async () => undefined,
      launch: async () => '%old',
      present: async () => true,
      lead: async () => 'unsent',
      journal: { record: () => undefined },
      nowMs: () => n.w.now,
    } as unknown as StuckLadderPorts;
    const state = {
      assignments: {
        s1: {
          wardenId: 'w0',
          spawnedAt: at(-30),
          capability: 'c',
          kinds: ['unattended_question'],
          reportPath: '/r.md',
          targetLaunch: '%old',
        },
      },
      investigations: [
        {
          id: 'w0',
          scope: 'session',
          origin: 'jev',
          targetId: 's1',
          anomalyKind: 'unattended_question',
          startedAt: at(-30),
          reportPath: '/r.md',
        },
      ],
    } as Partial<WardenRuntimeState>;
    const subject = harness({
      config: allowed(),
      fleet: [session({ id: 's1', status: 'running' })],
      ...n.ports,
      now: () => n.w.now,
      state,
      reports: { '/r.md': report },
      ladder: new WardenStuckLadder(ports),
    });
    await subject.service.run({ force: false });
    should(calls).eql([]);
    should(Object.keys(subject.state().assignments ?? {})).eql(['s1']);
    should(subject.state().recoveryRestarts ?? {}).eql({});
    should(subject.state().investigations?.[0]?.finishedAt).be.undefined();
  });
});

describe('a restart whose stop is refused at the call itself', () => {
  it('should send no start and leave nothing behind: no episode, no delay, no budget', async () => {
    const n = net();
    const calls: string[] = [];
    const ports = {
      stopBaseline: async () => ({ count: 0, last: 'null' }),
      monotonicMs: () => n.w.now,
      remedies: {
        interrupt: async () => ({ pressed: true }),
        nudgeReceipt: async () => ({ delivered: true }),
        stop: async () => undefined,
      },
      startCheck: async () => undefined,
      stopped: async () => ({ state: 'stopped', cause: 'own-stop' }),
      // The gate at the stop itself found the link down although the ladder's own earlier look did not.
      stop: async () => {
        throw new OfflineRefusedError();
      },
      start: async () => {
        calls.push('start');
        return { kind: 'started' };
      },
      outage: () => undefined,
      gate: async () => undefined,
      launch: async () => '%old',
      present: async () => true,
      lead: async () => 'unsent',
      journal: { record: () => undefined },
      nowMs: () => n.w.now,
    } as unknown as StuckLadderPorts;
    const ladder = new WardenStuckLadder(ports);
    let written: WardenRuntimeState | undefined;
    const pass = await ladder.restartReviewed('s1', '%old', undefined, {} as WardenRuntimeState, async next => {
      written = next;
    });
    should(calls).eql([]);
    // Nothing happened: no act, no delay, no episode and no restart budget charged.
    should(pass.act).be.undefined();
    should(pass.offline).be.true();
    should(written?.recoveryEpisodes?.s1).be.undefined();
    should(written?.recoveryRestarts?.s1).be.undefined();
  });
});
