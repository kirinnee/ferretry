import { apiHostOf, type FerretId, type HarnessKey } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { PROVIDER_HOSTS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { LIVENESS_TAIL_EVENTS, modelEvidence } from '../fleet.ts';
import { Connectivity } from '../lib/connectivity.ts';
import { endedDisorderly, hasNetworkSign, NetworkWitness, providerHostsOf } from '../lib/outage.ts';
import { OutagePickup } from '../lib/outage-pickup.ts';
import { instantMs } from '../lib/time.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the fleet's transcripts are looked at for a network sign (a stamp that did not move is not read). */
const SIGN_LOOK_SECONDS = 30;

function register({
  kernel,
  ferrets,
  conversation,
  nowMs,
  remedies,
  ladderHeld,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'conversation' | 'nowMs' | 'remedies' | 'ladderHeld'>) {
  const store = new StateOutageStore(kernel.state);
  const probe = new ProviderProbe(kernel.fetch, kernel.clock);
  const connectivity = new Connectivity({
    probe: async host => await probe.reaches(host),
    nowMs,
    store,
    journal: (type, data) => kernel.log.info(type, scalars(data)),
  });
  let lastHosts: readonly string[] = [];

  const hostsOfHarness = (harness: HarnessKey): readonly string[] =>
    providerHostsOf(apiHostOf(ferrets.harnessFacts(harness)));
  const hostsOf = async (ferret: string): Promise<readonly string[]> => {
    const found = await ferrets.get(ferret as FerretId);
    return found === undefined ? [] : hostsOfHarness(found.harness);
  };

  // THE DOOR: every act on a ferret asks it first (`remedies.ts`). Offline, nothing is nudged, interrupted, stopped,
  // restarted, resumed or moved. A test that is unclear opens the door, as before this rule.
  const door = async (ferret: string): Promise<string | undefined> => {
    const hosts = await hostsOf(ferret);
    if (hosts.length > 0) lastHosts = hosts;
    return (await connectivity.check(hosts)) === 'offline'
      ? 'the internet is down: every provider host asked failed at the connection'
      : undefined;
  };

  const pickup = new OutagePickup({
    outages: store,
    candidates: async () => {
      const all = await ferrets.list();
      const leads = new Set(all.flatMap(f => (f.parent === undefined ? [] : [f.parent])));
      const out = await Promise.all(
        all
          .filter(f => f.state !== 'stopped')
          .map(async f => {
            const id = f.id;
            const evidence = await modelEvidence(conversation, id).catch(() => undefined);
            const log = await conversation.transcriptLog?.(id, { limit: LIVENESS_TAIL_EVENTS }).catch(() => undefined);
            return {
              id,
              lead: leads.has(id) || f.role === 'lead',
              autonomous: f.mode === 'auto',
              alive: f.state === 'working' || f.state === 'idle',
              lastProgressMs: evidence?.at === undefined ? undefined : instantMs(evidence.at),
              disorderly: log?.ok === true && endedDisorderly(log.value.log),
            };
          }),
      );
      return out;
    },
    held: async ferret => await ladderHeld(ferret),
    nudge: async (ferret, message) => await remedies.nudge(ferret, message),
    nowMs,
    journal: (type, data) => kernel.log.info(type, scalars(data)),
  });

  // Trigger 1: two ferrets with a network sign in their transcript within a minute = ONE test.
  const witness = new NetworkWitness();
  const stamps = new Map<string, string>();
  const look = async (): Promise<void> => {
    if (await connectivity.isOffline()) return;
    for (const f of await ferrets.list()) {
      if (f.state === 'stopped') continue;
      const stamp = await conversation.transcriptStamp?.(f.id).catch(() => undefined);
      if (stamp === undefined || stamps.get(f.id) === stamp) continue;
      stamps.set(f.id, stamp);
      const log = await conversation.transcriptLog?.(f.id, { limit: LIVENESS_TAIL_EVENTS }).catch(() => undefined);
      if (log?.ok !== true || !hasNetworkSign(log.value.log)) continue;
      const hosts = hostsOfHarness(f.harness);
      if (hosts.length > 0) lastHosts = hosts;
      if (witness.see(f.id, nowMs())) await connectivity.retest(lastHosts.length > 0 ? lastHosts : PROVIDER_HOSTS);
    }
  };

  // While offline: the same one test every 30 s; back online: the pick-up, a batch at a time.
  const tick = async (): Promise<void> => {
    try {
      if (await connectivity.isOffline()) {
        await connectivity.retest(lastHosts.length > 0 ? lastHosts : PROVIDER_HOSTS);
        return;
      }
      await pickup.batch();
      await look();
    } catch {
      // The next tick tries again; nothing here may take a sweep down.
    }
  };

  return {
    bindings: { door },
    lifecycleOrder: 99,
    arm: (stopped: () => boolean) => {
      const stopTick = kernel.clock.every(milliseconds(SIGN_LOOK_SECONDS * 1000), () => {
        if (!stopped()) void tick();
      });
      return { stopTick };
    },
  };
}

export default {
  id: 'offline',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
