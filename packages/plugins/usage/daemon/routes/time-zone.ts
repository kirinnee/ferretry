import { type CallContext, errorResponse, jsonResponse } from '@ferretry/kernel/contract';
import { DeviceTimeZoneSchema } from '../../contract/index.ts';
import type { StateReminderZone } from '../adapters/usage/state-reminder-zone.ts';
import { parseBody } from '../lib/body.ts';

/** An owner device in use reports its zone. A fact for reminders only: no config file is read or written. */
export const deviceTimeZoneHandler = (zone: Pick<StateReminderZone, 'report'>) => async (call: CallContext) => {
  if (call.request.principal?.kind !== 'device')
    return errorResponse(403, 'Only an owner device can report its time zone.', 'owner_device_required');
  const { timeZone } = await parseBody(call.request, DeviceTimeZoneSchema);
  await zone.report(timeZone);
  return jsonResponse({ timeZone });
};
