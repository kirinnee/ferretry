import { ApiError, type CallContext, errorResponse, jsonResponse } from '@ferretry/kernel/contract';
import { claimOwnerValue, type GateApi, ownerValueDevice, type OwnerValueTarget } from '@ferretry/core-gate/contract';
import { z } from 'zod';
import { scopedKey, SecretNameSchema, SecretTargetSchema, type SecretTarget } from '../../../contract/index.ts';
import { parseBody } from '../api/body.ts';
import type { SecretCipherPort, SecretDocumentStore } from './types.ts';

export const RevealSecretRequestSchema = z.strictObject({ name: SecretNameSchema, scope: SecretTargetSchema });

/** The seventh named holder: one exact scoped entry, only to the governed owner's passkey-bound reveal route. */
export class SecretOwnerReveal {
  constructor(
    private readonly store: SecretDocumentStore,
    private readonly cipher: SecretCipherPort,
  ) {}
  async reveal(name: string, scope: SecretTarget): Promise<string> {
    const key = scopedKey(scope, name);
    const document = await this.store.read();
    if (document === undefined || !Object.hasOwn(document.entries, key))
      throw new ApiError(404, 'This scoped secret no longer exists.', 'unknown_secret');
    if (document.cipher !== this.cipher.algorithm)
      throw new ApiError(503, 'The secret store could not be opened.', 'vault_unavailable');
    const value = (await this.cipher.openAll({ [key]: document.entries[key]! })).get(key);
    if (value === undefined) throw new ApiError(503, 'The secret could not be opened.', 'vault_unavailable');
    return value;
  }
}

export const secretRevealRoute = (gate: GateApi, holder: SecretOwnerReveal) => async (call: CallContext) => {
  const device = ownerValueDevice(call, 'secrets');
  const values = gate.ownerValues;
  if (values === undefined) throw new ApiError(503, 'Owner reveals are unavailable.', 'reveal_unavailable');
  const { name, scope } = await parseBody(call.request, RevealSecretRequestSchema);
  const target: OwnerValueTarget = {
    kind: 'secret',
    name,
    scope: scope.scope,
    ...(scope.scope === 'machine' ? {} : { scopeId: scope.id }),
  };
  try {
    const refused = await claimOwnerValue(call, values, device, target, 'secrets');
    if (refused !== undefined) {
      await values.record(device, target, 'refused');
      return refused;
    }
    const value = await holder.reveal(name, scope);
    await values.record(device, target, 'succeeded');
    const response = jsonResponse({ value }, 200, { 'Cache-Control': 'no-store' });
    return {
      ...response,
      late: () =>
        values.live(device)
          ? response
          : {
              ...errorResponse(403, 'This device was revoked.', 'owner_device_revoked'),
              headers: new Map([['cache-control', 'no-store']]),
            },
    };
  } catch (error) {
    await values.record(device, target, 'refused');
    throw error;
  }
};
