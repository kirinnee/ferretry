import { randomUUID } from 'node:crypto';
import { headerValue, jsonResponse } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { FERRET_SETTINGS_REQUEST_ID_HEADER } from '../../contract/ferret-settings.ts';
import { RuntimeControlError } from '../../contract/index.ts';
import { changeFromRoute, changeFromTool, FerretSettingsService } from '../lib/ferret-settings/index.ts';
import { callerFerret, callerIsWarden } from './caller.ts';
import { raiseFastHeld } from './fast-hold.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * A ferret changing its own model, effort and fast mode (`POST /v1/ferrets/:ferretId/settings`, `fy ferret model|effort|fast`
 * and the `ferret_settings` tool): ONE service (`lib/ferret-settings`) over the runtime control, three doors onto it.
 *
 * The service keeps a change that finds the pane busy (the ferret asked from inside its own turn) and applies it when the ferret
 * is idle at its prompt. One worker per request re-reads the registry state as a level, so this feature latches stops and wakes it when the
 * ferret changes. Both slots (`ferretChanged`, `settingsTool`) are the `late` seam the composition root
 * calls, the same two-line seam every feature that needs a registry change or a tool uses.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, log, late } = f;
  const runtime = () => {
    const control = late.runtimeControl;
    if (control === undefined)
      throw new RuntimeControlError('unsupported', 'runtime controls are not offered by this Ferrets');
    return control;
  };
  const service = new FerretSettingsService({
    resolve: async reference => {
      await f.ready();
      return f.resolveFerret(reference);
    },
    // The registry's state is read as a LEVEL by the worker (idle? stopped? gone?), never inferred from an event.
    stateOf: ferret => f.registry.get(ferret)?.state,
    incarnationOf: ferret => f.registry.get(ferret)?.handle,
    control: async (caller, target, request, requestId, expectedHandle) =>
      await runtime().control(caller, target, { ...request, expectedHandle }, requestId),
    check: async (caller, target, request) => await runtime().check(caller, target, request),
    used: async (caller, ferret, requestId) => await runtime().requestUsed(caller, ferret, requestId),
    combinesEffort: async ferret => await runtime().takesEffortWithModel(ferret),
    modelConfirmOpen: async (caller, ferret) => await runtime().modelConfirmOpen(caller, ferret),
    // The owner is told through Asks: a notice about the ferret, kept current while it is open (a second ask is the same item).
    hold: async (ferret, caller) => await raiseFastHeld(f, ferret, caller),
    clientName: kernel.identity.binaries.client,
    journal: async (ferret, event, data) => await f.appendHistory(ferret, event, data),
    newRequestId: () => randomUUID(),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    warn: (message, fields) => log.warn(message, fields),
  });
  late.ferretChanged = payload => {
    if (payload.state === 'stopped' || f.registry.get(payload.ferret) === undefined) service.dropped(payload.ferret);
    else service.wake(payload.ferret);
  };
  late.settingsTool = async (call, input) =>
    // A Warden acts as no ferret, so it would read as a person here: it is refused, as on the route (which needs an operator).
    callerIsWarden(call)
      ? {
          text: 'A Warden may not change a ferret’s settings: it is not an operator, and acts as no ferret.',
          isError: true,
        }
      : await changeFromTool(service, callerFerret(call), input);
  return {
    routes: {
      'POST /v1/ferrets/:ferretId/settings': async call => {
        const target = await f.pathFerret(call);
        const requestId = headerValue(call.request, FERRET_SETTINGS_REQUEST_ID_HEADER)?.trim();
        const receipt = await changeFromRoute(
          service,
          callerFerret(call),
          target,
          await f.body(call),
          requestId === '' ? undefined : requestId,
        );
        return jsonResponse(receipt);
      },
    },
  };
}

export default { id: 'ferret-settings', register } satisfies FerretsFeature;
