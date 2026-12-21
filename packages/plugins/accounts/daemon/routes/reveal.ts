import type { AccountDirectory } from '../lib/accounts.ts';
import { claimOwnerValue, type GateApi, ownerValueDevice, type OwnerValueTarget } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import { AccountIdSchema } from '../../contract/routes/index.ts';
import { RevealAccountRequestSchema } from '../../contract/routes/reveal.ts';
import type { AccountReveal } from '../lib/account-reveal.ts';
import { parseBody } from '../lib/body.ts';

export const accountRevealRoute =
  (gate: GateApi, holder: AccountReveal, accounts: Pick<AccountDirectory, 'list'>) => async (call: CallContext) => {
    const device = ownerValueDevice(call, 'fleet');
    const values = gate.ownerValues;
    if (values === undefined) throw new ApiError(503, 'Owner reveals are unavailable.', 'reveal_unavailable');
    const parsed = AccountIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
    if (!parsed.success) throw new ApiError(400, 'That account id is not usable.', 'invalid_account');
    const id = parsed.data;
    const { field } = await parseBody(call.request, RevealAccountRequestSchema);
    const account = (await accounts.list()).accounts.find(each => each.id === id);
    const fieldLabel = field.startsWith('extra:')
      ? account?.extras?.find(each => each.id === field.slice(6))?.label
      : undefined;
    const target: OwnerValueTarget = {
      kind: 'account',
      account: id,
      field,
      ...(fieldLabel === undefined ? {} : { fieldLabel }),
    };
    try {
      const refused = await claimOwnerValue(call, values, device, target, 'fleet');
      if (refused !== undefined) {
        await values.record(device, target, 'refused');
        return refused;
      }
      const value = await holder.reveal(id, field);
      await values.record(device, target, 'succeeded');
      const response = jsonResponse({ value }, 200, { 'Cache-Control': 'no-store' });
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
