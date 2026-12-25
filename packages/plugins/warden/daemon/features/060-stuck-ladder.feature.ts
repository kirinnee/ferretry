import { kernelSecretSender, StateWardenStateStore } from '../adapters/index.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { type StuckAskerPorts, WardenStuckAsker } from '../lib/stuck-asker.ts';
import { CallBudget } from '../lib/decisions.ts';
import { JevTriageGuard } from '../lib/jev.ts';
import { daemonBusy } from '../lib/jev-memory.ts';
import { type WardenContext, type WardenBindings, scalars, stopwatch } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  nowMs,
  configStore,
  late,
}: Pick<WardenContext, 'kernel' | 'nowMs' | 'configStore'> & {
  readonly late: Pick<WardenBindings, 'leadMemory' | 'liveness' | 'takeSample' | 'leadTeller'>;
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
    // Only the PRICE in effect reaches the guard: without it no call is ever charged and the dollar cap never bites. The ENDPOINT and
    // the MODEL are NOT passed on: a changed `guard.endpoint` or `guard.model` is not held for the owner, so neither may decide where the
    // key goes or what a call costs (a dearer model at the old price would make the cap count too little).
    guard: settings =>
      new JevTriageGuard(kernelSecretSender(kernel.secrets), stopwatch, {
        usdPerMillionInputTokens: settings.usdPerMillionInputTokens,
      }),
    redactor: maskedRedactor(kernel.redaction),
    state: new StateWardenStateStore(kernel.state, late.leadMemory),
    config: configStore,
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  };
  const stuckAsker = new WardenStuckAsker(stuckPorts);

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
