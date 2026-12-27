/** How fast each maker's week is spent: the climbs the Status page draws its hour and day bars from. */
import { route } from '@ferretry/kernel/manifest';
import { cap } from '@ferretry/core-gate/contract';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('GET /v1/logins/burn', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a read' },
      guard: {
        none: 'instants and weighed percentages, and the NAMES of logins whose plan size is not known; no email, no token',
      },
    }),
  ],
});
