import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { PoolEntrySchema } from './wire.ts';

export const WorkerProxyPairSchema = z.strictObject({
  worker: z.string().regex(/^fy_device_id_[A-Za-z0-9_-]{22}$/u),
  proxy: z.string().min(1).max(32),
});
export const WORKER_PROXY_APPROVALS = defineState({
  name: 'worker-approvals',
  path: 'worker-approvals.json',
  store: 'json',
  format: 1,
  schema: z.array(WorkerProxyPairSchema.extend({ entry: PoolEntrySchema })),
  maxBytes: 128 * 1024,
  mode: 0o600,
});
