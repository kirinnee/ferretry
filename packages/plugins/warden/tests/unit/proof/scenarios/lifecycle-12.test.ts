import should from 'should';
import { DEFAULT_WARDEN_CONFIG } from '../../../../contract/wire.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../../../daemon/lib/stuck-ladder.ts';
import {
  parseWardenRuntimeState,
  type InterruptEpisode,
  type WardenRuntimeState,
} from '../../../../daemon/lib/state.ts';
import { enabled, harness } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-12, "Silent after a nudge" (site-warden lifecycle.mdx). Test: "a ferret that ignores nudges. Restarted,
 * then the lead is told once." The ladder presses its interrupt key, the ferret stays silent, the ladder restarts it
 * once under its rolling budget; a ferret that is still silent after the restarts are spent is told to its lead, once,
 * across every later pass. The owner hears nothing: the ladder has no owner port (the lead is the audience).
 * Copied from `fix-ladder-restart.test.ts` (the original still runs there).
 */

const NOW = Date.parse('2026-12-20T01:00:00Z');
const AT = new Date(NOW - 300_000).toISOString();
const silent: InterruptEpisode = {
  at: AT,
  episode: AT,
  launch: '%old',
  phase: 'pressed',
  pressedAt: AT,
  messaged: 'delivered',
};

function world() {
  const w = {
    state: { recoveryEpisodes: { f: { ...silent } } } as WardenRuntimeState,
    live: true,
    launch: '%old',
    calls: [] as string[],
    told: [] as unknown[],
  };
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => NOW,
    remedies: {
      interrupt: async () => ({ pressed: true }),
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {
        throw Error('bare stop');
      },
    },
    gate: async (_id, _act, episode) => (episode?.launch === w.launch ? undefined : 'moved'),
    launch: async () => w.launch,
    present: async () => true,
    stop: async () => {
      w.calls.push('stop');
      w.live = false;
      return true;
    },
    startCheck: async () => undefined,
    stopped: async () => (w.live ? { state: 'live' } : { state: 'stopped', cause: 'own-stop' }),
    start: async () => {
      w.calls.push('resume');
      w.live = true;
      w.launch = '%new';
      return { kind: 'started' };
    },
    lead: async request => {
      w.told.push(request.cause);
      return 'pending';
    },
    journal: { record: () => {} },
    nowMs: () => NOW,
  };
  const run = async () => {
    const pass = await new WardenStuckLadder(ports).run(
      w.state.recoveryEpisodes?.f?.phase === 'pressed' ? [{ sessionId: 'f', kind: 'unanswered' }] : [],
      { ...DEFAULT_WARDEN_CONFIG, mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: true, kill: false } },
      parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state))),
      async next => {
        w.state = next;
      },
    );
    w.state = pass.state;
    return pass;
  };
  return { w, run };
}

proofScenario('lifecycle-12', 'a ferret that ignores nudges', () => {
  proofTest(
    'should restart it once, and tell its lead once when the restarts are spent, the owner nothing',
    async () => {
      // Arrange: the nudge was pressed five minutes ago and the ferret stayed silent.
      const { w, run } = world();
      const subject = harness({ config: enabled() });

      // Act: the first pass restarts it; later the same ferret is silent again with every restart spent.
      const first = await run();
      const restarted = [...w.calls];
      w.state = {
        ...w.state,
        recoveryEpisodes: { f: { ...silent, launch: w.launch } },
        recoveryRestarts: { f: [AT, AT, AT] },
      };
      await run();
      await run();
      await subject.service.run({ force: false });

      // Assert
      should(restarted).eql(['stop', 'resume']);
      should(first.acts[0]).containEql({ action: 'restart', outcome: 'done' });
      should(w.told).have.length(1);
      expectOwnerHeard(subject, none());
    },
  );
});
