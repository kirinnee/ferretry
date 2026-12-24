/** The paired person can end one stray damaged stamp, after Loops confirms no member row owns it. */
import { audit } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import { FLEET_CONFIGURE, fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('GET /v1/ferrets/:ferretId/loop-run/repair', {
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: { skip: 'reads the revision of one stray damaged run stamp' },
      guard: { none: 'ferret id and an opaque file revision' },
    }),
    route('POST /v1/ferrets/:ferretId/loop-run/repair', {
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: audit('fleet.configured'),
      guard: { none: 'ferret id and its exact damaged-stamp revision' },
      naturallyIdempotent: 'an ended stamp is no longer damaged; a fresh proof claims one exact damaged revision',
    }),
  ],
});
