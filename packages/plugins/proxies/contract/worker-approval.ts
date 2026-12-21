import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { PoolEntrySchema } from './wire.ts';

export const WorkerProxyPairSchema = z.strictObject({
  worker: z.string().regex(/^fy_device_id_[A-Za-z0-9_-]{22}$/u),
  proxy: z.string().min(1).max(32),
});
/** Authenticated by Vault; a damaged file grants nothing while the proxy route keeps serving. */
const sealed = defineSealedDocument({
  name: 'worker-approvals',
  path: 'worker-approvals.json',
  additionalData: 'worker-proxy:',
});
export const WORKER_PROXY_APPROVALS = {
  ...sealed,
  state: { ...sealed.state, onDamaged: { narrower: 'No worker proxy approvals; machine routing remains in effect.' } },
};
export const WorkerProxyRecordsSchema = z.array(
  WorkerProxyPairSchema.extend({
    entry: PoolEntrySchema,
    approvalId: z.uuid(),
    approvedAt: InstantSchema,
    workerCreatedAt: InstantSchema,
  }),
);
