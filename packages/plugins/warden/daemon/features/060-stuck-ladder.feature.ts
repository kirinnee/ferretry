import type { FerretId } from '@ferretry/core-ferrets/contract';
import { kernelSecretSender, StateWardenStateStore } from '../adapters/index.ts';
import { livenessTargets } from '../fleet.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { type StuckAskerPorts, WardenStuckAsker } from '../lib/stuck-asker.ts';
import { WardenStuckLadder } from '../lib/stuck-ladder.ts';
import { liveGate } from '../lib/stuck-gate.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { JevTriageGuard } from '../lib/jev.ts';
import { type WardenContext, type WardenBindings, scalars, stopwatch } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  ferrets,
  nowMs,
  configStore,
  remedies,
  fleetNow,
  ladderHeld,
  late,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'nowMs' | 'configStore' | 'remedies' | 'fleetNow' | 'ladderHeld'> & {
  readonly late: Pick<WardenBindings, 'leadMemory' | 'liveness' | 'takeSample' | 'leadTeller'>;
}) {
  // What the sweep and the stuck ladder's model step (`stuck-asker.ts`) share: one guard, one redactor, one state.
  const investigationsHeld = (): boolean => kernel.loop?.machineHold?.().shedOptional === true;
  const stuckPorts: StuckAskerPorts = {
    investigationsHeld,
    guard: () => new JevTriageGuard(kernelSecretSender(kernel.secrets), stopwatch),
    redactor: maskedRedactor(kernel.redaction),
    state: new StateWardenStateStore(kernel.state, late.leadMemory),
    config: configStore,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  };
  const stuckAsker = new WardenStuckAsker(stuckPorts);
  // Steps 3 and 4 of the stuck ladder (`stuck-ladder.ts`): interrupt a ferret that did not answer the nudge, stop one that did not
  // answer that, and tell its lead. A ferret counts as working while its status says so, or says the ladder interrupted it.
  const launchKey = async (id: string): Promise<string> =>
    `L${parseWardenRuntimeState(await stuckPorts.state.read()).launches?.[id] ?? 0}`;
  const stuckLadder = new WardenStuckLadder({
    remedies,
    gate: async (id, act, episode) =>
      await liveGate(
        {
          ferret: async ferret => {
            const found = await ferrets.get(ferret as FerretId);
            if (found === undefined) return undefined;
            return {
              state: found.state,
              mode: found.mode ?? 'interactive',
              waiting: found.waiting !== undefined,
              ...(found.working === undefined ? {} : { workingUntil: found.working.until }),
              finished: found.finishedAt !== undefined,
            };
          },
          prompt: async ferret => await ferrets.prompt?.(ferret as FerretId),
          ownerHold: ladderHeld,
          launch: launchKey,
          launchedSince: (ferret, ms) => late.liveness.launchedSince(ferret, ms),
          compacting: ferret => late.liveness.isCompacting(ferret),
          fresh: async ferret => {
            const target = livenessTargets(await fleetNow()).find(candidate => candidate.id === ferret);
            if (target === undefined) return 'it is not in the fleet';
            return late.liveness.freshLife(target, await late.takeSample(target));
          },
          nowMs,
        },
        id,
        act,
        episode,
      ),
    launch: launchKey,
    ended: async id => {
      const found = await ferrets.get(id as FerretId);
      return found === undefined || found.state === 'stopped' ? 'ended' : 'live';
    },
    lead: async request => await late.leadTeller.tell(request),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });

  return { bindings: { investigationsHeld, stuckPorts, stuckAsker, stuckLadder } };
}

export default {
  id: 'stuck-ladder',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
