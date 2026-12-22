import { claimOwnerValue, type GateApi, ownerValueDevice, type OwnerValueTarget } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, textResponse } from '@ferretry/kernel/contract';
import { ExportAccountsRequestSchema } from '../../contract/routes/export.ts';
import type { AccountExport } from '../lib/account-export.ts';
import { parseBody } from '../lib/body.ts';

export const accountExportRoute = (gate: GateApi, holder: AccountExport) => async (call: CallContext) => {
  const device = ownerValueDevice(call, 'fleet');
  const values = gate.ownerValues;
  if (values === undefined) throw new ApiError(503, 'Owner exports are unavailable.', 'export_unavailable');
  const selection = await parseBody(call.request, ExportAccountsRequestSchema);
  const target: OwnerValueTarget = { kind: 'export', ...selection };
  try {
    const refused = await claimOwnerValue(call, values, device, target, 'fleet');
    if (refused !== undefined) {
      await values.record(device, target, 'refused');
      return refused;
    }
    const csv = await holder.export(selection);
    await values.record(device, target, 'succeeded');
    const response = {
      ...textResponse(csv, 200, 'text/csv; charset=utf-8'),
      headers: new Map([
        ['content-type', 'text/csv; charset=utf-8'],
        ['cache-control', 'no-store'],
        ['content-disposition', 'attachment; filename="accounts.csv"'],
        ['x-content-type-options', 'nosniff'],
      ]),
    };
    return {
      ...response,
      late: () =>
        values.live(device)
          ? response
          : jsonResponse({ error: 'This device was revoked.', code: 'owner_device_revoked' }, 403, {
              'Cache-Control': 'no-store',
            }),
    };
  } catch (error) {
    await values.record(device, target, 'refused');
    throw error;
  }
};
