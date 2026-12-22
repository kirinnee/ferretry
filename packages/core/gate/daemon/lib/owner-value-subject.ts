import { createHash } from 'node:crypto';
import type { OwnerValueSubject, OwnerValueTarget } from '../../contract/owner-values.ts';

/** Only metadata is hashed. A new nonce makes each selection's next act require a new proof. */
export function ownerValueSubject(target: OwnerValueTarget, nonce: string): OwnerValueSubject {
  return target.kind === 'export'
    ? `ax_${createHash('sha256').update(JSON.stringify(target)).digest('hex')}_${nonce}`
    : `rv_${nonce}`;
}
