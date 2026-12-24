/** Money authority belongs to this home and exact spec text, outside the portable task body. */
import { createHash } from 'node:crypto';
import type { Task } from '../../../contract/index.ts';

export interface SpecMoneyApproval {
  readonly version: number;
  readonly digest: string;
  readonly usd: number;
  readonly at: string;
}

export const specMoneyIdentity = (task: Task): Pick<SpecMoneyApproval, 'version' | 'digest'> | undefined => {
  const spec = task.work?.spec;
  if (spec?.markdown === undefined || spec.approved?.via !== 'owner') return undefined;
  return { version: spec.version, digest: createHash('sha256').update(spec.markdown).digest('hex') };
};
