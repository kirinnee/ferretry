import { kernelSecretSender, StateWardenStateStore } from '../adapters/index.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { type StuckAskerPorts, WardenStuckAsker } from '../lib/stuck-asker.ts';
import { CallBudget } from '../lib/decisions.ts';
import { SpendStop } from '../lib/spend-stop.ts';
import { JevTriageGuard } from '../lib/jev.ts';
import { daemonBusy } from '../lib/jev-memory.ts';
import { type WardenContext, type WardenBindings, scalars, stopwatch } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  nowMs,
  configStore,
  host,
  late,
}: Pick<WardenContext, 'kernel' | 'nowMs' | 'configStore' | 'host'> & {
  readonly late: Pick<WardenBindings, 'leadMemory' | 'liveness' | 'takeSample' | 'leadTeller' | 'loop'>;
}) {
  // What the sweep and the stuck ladder's model step (`stuck-asker.ts`) share: one guard, one redactor, one state.
  const investigationsHeld = (): boolean => kernel.loop?.machineHold?.().shedOptional === true;
  // Jev's ONE small question is one web call and costs the machine nothing: it is held only when the DAEMON itself is late or
  // out of memory, never for load, a processor stall or the disk (starting an investigator stays held for those). The hold's
  // `reason` names only the winning cause (load beats a late loop), so the strain is read: it names every cause that is active.
  const jevHeld = (): boolean => daemonBusy(kernel.loop?.machineHold?.(), kernel.loop?.machineStrain?.());
  const stuckPorts: StuckAskerPorts = {
    investigationsHeld,
    jevHeld,
    stuckBudget: new CallBudget(nowMs),
    // Every guard setting in effect reaches the guard: the price (without it no call is ever charged and the dollar cap never bites), the
    // model and the named endpoint with its own host only. A change to the endpoint or the model is HELD for the owner
    // (`wardenLoosens`), so a ferret's edit of warden.yaml cannot decide where the key goes or what a call costs.
    guard: settings =>
      new JevTriageGuard(kernelSecretSender(kernel.secrets), stopwatch, {
        model: settings.model,
        usdPerMillionInputTokens: settings.usdPerMillionInputTokens,
        ...(settings.endpoint === undefined
          ? {}
          : { endpoint: settings.endpoint, hosts: [new URL(settings.endpoint).hostname] }),
      }),
    // The stop is built below, from the asker this object builds: asked for later, never now.
    spend: { claim: async chars => await stop.claim(chars) },
    redactor: maskedRedactor(kernel.redaction),
    state: new StateWardenStateStore(kernel.state, late.leadMemory),
    config: configStore,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  };
  const stuckAsker = new WardenStuckAsker(stuckPorts);
  const stop = new SpendStop({
    day: async () => await stuckAsker.day(),
    write: async costUsd => await late.loop.exclusive(async () => await stuckAsker.noteSpend(costUsd)),
  });
  // ONE daily dollar stop for every ask to Jev: the decision API (Work's waits, the command prompts) asks through the same day's dollars.
  // It does not wait for the sweep's section: the cost is counted at once and stored when the section is free (`spend-stop.ts`).
  host.decisions?.bindSpend(stop);

  return { bindings: { investigationsHeld, jevHeld, stuckPorts, stuckAsker } };
}

export default {
  id: 'stuck-ladder',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
