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
    // Every guard setting in effect reaches the guard: without the price no call is ever charged and the dollar cap never bites; a
    // named endpoint is the one the key may reach (as for the decision API: only its own host).
    guard: settings =>
      new JevTriageGuard(kernelSecretSender(kernel.secrets), stopwatch, {
        model: settings.model,
        usdPerMillionInputTokens: settings.usdPerMillionInputTokens,
        ...(settings.endpoint === undefined
          ? {}
          : { endpoint: settings.endpoint, hosts: [new URL(settings.endpoint).hostname] }),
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
