import { randomUUID } from 'node:crypto';
import { headerValue, jsonResponse } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { FERRET_SETTINGS_REQUEST_ID_HEADER } from '../../contract/ferret-settings.ts';
import { RuntimeControlError } from '../../contract/index.ts';
import { changeFromRoute, changeFromTool, FerretSettingsService, heldNotice } from '../lib/ferret-settings/index.ts';
import { callerFerret, callerIsWarden } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * A ferret changing its own model, effort and fast mode (`POST /v1/ferrets/:ferretId/settings`, `fy ferret model|effort|fast`
 * and the `ferret_settings` tool): ONE service (`lib/ferret-settings`) over the runtime control, three doors onto it.
 *
 * The service queues a change that finds the pane busy (the ferret asked from inside its own turn) and applies it when that
 * turn ends, so this feature also listens to the ferret's state: `idle` is a turn that ended, `stopped` is a queue that goes
 * with it. Both reach it through the `late` slots the composition root calls (`ferretChanged`, `settingsTool`), which is
 * the same two-line seam every feature that needs a registry change or a tool uses.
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
    control: async (caller, target, request, requestId) => await runtime().control(caller, target, request, requestId),
    check: async (caller, target, request) => await runtime().check(caller, target, request),
    combinesEffort: async ferret => await runtime().takesEffortWithModel(ferret),
    modelConfirmOpen: async (caller, ferret) => await runtime().modelConfirmOpen(caller, ferret),
    // The owner is told through Asks: a notice about the ferret, kept current while it is open (a second ask is the same item).
    hold: async (ferret, caller) => {
      await f.needs.asks.notify(heldNotice(ferret, caller, kernel.identity.binaries.client), {
        requestId: `ferret-settings.hold:${randomUUID()}`,
        raiseKey: `ferret-settings.fast:${ferret}`,
        mode: 'standing',
      });
    },
    clientName: kernel.identity.binaries.client,
    journal: async (ferret, event, data) => await f.appendHistory(ferret, event, data),
    newRequestId: () => randomUUID(),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    warn: (message, fields) => log.warn(message, fields),
  });
  late.ferretChanged = payload => {
    void service
      .observed(payload)
      .catch(error => log.warn('a queued settings change failed', { ferret: payload.ferret, error: String(error) }));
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
