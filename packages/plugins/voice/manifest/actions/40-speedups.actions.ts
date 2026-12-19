/** The speed-up keys' status and Test (today's `speedups.ts`): names and instants only, never a key. */
import { audit, cap } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('GET /v1/speedups', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('secrets', 'use'),
      noStore: true,
      audit: { skip: 'a read of secret names and instants; it never opens the vault' },
      guard: { none: 'names, booleans, instants and fixed sentences; no key and no provider body' },
    }),
    route('POST /v1/speedups/:provider/test', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('secrets', 'use'),
      noStore: true,
      // A Test spends one provider key on the operator's account; the secret's NAME is the subject.
      audit: audit('secrets.used'),
      guard: { none: 'a code and one fixed sentence; never the provider body' },
      naturallyIdempotent:
        'the stored result for the provider is replaced by the newest, never appended; a repeat spends one more call',
    }),
  ],
});
