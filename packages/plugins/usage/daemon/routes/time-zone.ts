import { type CallContext, type ConfigPort, errorResponse, jsonResponse } from '@ferretry/kernel/contract';
import { DeviceTimeZoneSchema, USAGE_CONFIG } from '../../contract/config.ts';
import { parseBody } from '../lib/body.ts';

/** A paired OWNER device reports itself; members, ferrets and connectors cannot move the owner's calendar. */
export const deviceTimeZoneHandler = (config: Pick<ConfigPort, 'file' | 'write'>) => async (call: CallContext) => {
  if (call.request.principal?.kind !== 'device')
    return errorResponse(403, 'Only an owner device can report its time zone.', 'owner_device_required');
  const { timeZone } = await parseBody(call.request, DeviceTimeZoneSchema);
  if (config.file(USAGE_CONFIG)?.timeZone === timeZone) return jsonResponse({ timeZone });
  // One changed key through the standard writer: comments and unrelated held budget edits survive.
  const written = await config.write(USAGE_CONFIG, undefined, { patch: { timeZone } });
  if (written.kind !== 'written')
    return errorResponse(
      409,
      'The time zone could not be saved. The next connection will try again.',
      'time_zone_not_saved',
    );
  return jsonResponse({ timeZone });
};
