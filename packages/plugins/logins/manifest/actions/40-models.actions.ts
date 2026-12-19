/** The model catalogs (today's models.ts): reads and a refresh that spends nothing, and each login's own model list. */
import { route } from '@ferretry/kernel/manifest';
import { cap } from '@ferretry/core-gate/contract';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    // The model catalogs (today's models.ts): reads and a refresh that spends nothing.
    route('GET /v1/models', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a read' },
      guard: { none: 'labels, model ids and tiers only' },
    }),
    // A picker's open: one read of a login's own model list, with its key on that one request to that one host, and
    // only when the held list is a day old or more. It can never aim a request at the provider on demand.
    route('POST /v1/logins/:loginId/model-list/refresh', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: {
        skip: 'each read of the key writes its own secrets.used (the list read, docs/audit.md); a refresh spends nothing',
      },
      guard: { none: 'model ids only; no key, price or provider body has a field' },
      naturallyIdempotent: 'refetches the model list of one login; repeating stores the same list',
    }),
    // "Refresh list": the same read at once. Configure, like the keyed Test, because it is the call that makes the
    // provider be asked whenever the caller likes (still held to the attempt cooldowns).
    route('POST /v1/logins/:loginId/model-list/force', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: {
        skip: 'each read of the key writes its own secrets.used (the list read, docs/audit.md); a refresh spends nothing',
      },
      guard: { none: 'model ids only; no key, price or provider body has a field' },
      naturallyIdempotent: 'refetches the model list of one login now; repeating stores the same list',
    }),
    route('POST /v1/models/refresh', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a refresh is a read that spends nothing (no rule today)' },
      guard: { none: 'labels, model ids and tiers only' },
      naturallyIdempotent: 'rereads the model catalogs; repeating gives the same view',
    }),
    route('POST /v1/models/local/refresh', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a read of this machine; it spends nothing (no rule today)' },
      guard: { none: 'model ids and sizes of a local server only' },
      naturallyIdempotent: 'rereads the models installed on this machine; repeating gives the same view',
    }),
  ],
});
