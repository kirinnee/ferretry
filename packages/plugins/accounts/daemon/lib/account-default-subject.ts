import { createHash } from 'node:crypto';
import type { PutAccountDefaultRequest } from '../../contract/routes/index.ts';

/**
 * The subject an `approve-account-default` proof is bound to: `ad_` and the whole SHA-256 of THIS default (scope, place, key,
 * account), so a proof for one line puts that line into effect and no other.
 */
export function accountDefaultSubject(change: PutAccountDefaultRequest): `ad_${string}` {
  const text = JSON.stringify([
    'ferretry.account-default.v1',
    change.scope,
    change.within ?? null,
    change.key,
    change.account,
  ]);
  return `ad_${createHash('sha256').update(text).digest('hex')}`;
}
