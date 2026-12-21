import { milliseconds } from '@ferretry/std';
import { StateMachineMembers } from '../adapters/index.ts';
import { builderSender, ciRunsOf, episodeTold, openPulls } from '../ci-waits.ts';
import { doneFresh } from '../done-check.ts';
import { CI_WAITS_REF } from '../lib/ci-waits.ts';
import { WardenCiWaits } from '../lib/ci-waits-service.ts';
import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the CI look runs: each look is one read of GitHub per pull request a ferret holds, and a wait it names is minutes long. */
export const WARDEN_CI_TICK_SECONDS = 120;

function register({
  kernel,
  ferrets,
  conversation,
  host,
  fleetNow,
  ladderHeld,
  currentConfig,
  late,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'conversation' | 'host' | 'fleetNow' | 'ladderHeld' | 'currentConfig'> & {
  readonly late: Pick<WardenBindings, 'leadTeller'>;
}) {
  // ── CI waits (piece 33): a check hung at twice its usual time, or a base broken, said to the lead (`ci-waits.ts`) ────
  // Not a sweep step: its own tick, one look at a time, and a telling the teller records before it is delivered.
  const ciWaits = new WardenCiWaits({
    config: async () => {
      const config = await currentConfig();
      return { enabled: config.enabled, mayNudge: config.mayActAlone.nudge };
    },
    fresh: doneFresh({ rosterComplete: async () => (await ferrets.rosterComplete?.()) === true, fleet: fleetNow }),
    pulls: async () => (host.pulls?.() === undefined ? undefined : await openPulls(host.board())),
    ciRuns: ciRunsOf(() => host.pulls?.()),
    lead: async request => await late.leadTeller.tell(request),
    reopen: async (sessionId, causeKey) => await late.leadTeller.reopen(sessionId, 'ci_wait', causeKey),
    // The ferret holding a conflicting pull request is typed to merge the base: never into a screen a person holds, never kept waiting.
    builder: builderSender(conversation, ladderHeld),
    builderTold: episodeTold(conversation),
    // Every lead above the builder is asked of Mailbox itself before an episode is told to anyone.
    leadTold: async (lead, sendId) => await late.leadTeller.holds(lead, sendId),
    end: async causeKey => await late.leadTeller.end('ci_wait', causeKey),
    memory: new StateMachineMembers(kernel.state, CI_WAITS_REF),
    journal: { record: (type, data) => kernel.log.info(type, data) },
  });

  return {
    bindings: {},
    lifecycleOrder: 4,
    arm: (stopped: () => boolean) => {
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || stopped()) return;
        looking = true;
        try {
          await ciWaits.look();
        } finally {
          looking = false;
        }
      };
      return { stopTick: kernel.clock.every(milliseconds(WARDEN_CI_TICK_SECONDS * 1000), () => void look()) };
    },
  };
}

export default {
  id: 'ci-waits',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
