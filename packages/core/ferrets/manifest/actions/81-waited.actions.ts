/** A wait renews its lease and reads the word "over without done": `POST /v1/ferrets/:ferretId/waited`. */
import { route } from '@ferretry/kernel/manifest';
import { FLEET_USE, fragment } from '../kit.ts';

export default fragment({
  routes: [
    // A person any ferret, a ferret itself and its helpers (stricter than a summary read), and it answers chat text, hence the
    // `secrets` guard. The lease it renews lives in memory only; there is no call that ends it.
    route('POST /v1/ferrets/:ferretId/waited', {
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      audit: {
        skip: 'a wait polls this every few seconds; the question it may cause is a message in the Mailbox ledger',
      },
      guard: 'secrets',
      naturallyIdempotent:
        'a repeat renews the same lease and reads the same word; a question is claimed once per turn',
    }),
  ],
});
