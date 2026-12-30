/** Own accounts of the tools that sign in by themselves (Kiro): the list, add, name and switch, remove. */
import { route } from '@ferretry/kernel/manifest';
import { audit, cap, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { LOGINS_AUDIT } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

const CHANGE = { minimum: 'operator', caller: 'person', noStore: true } as const;

export default fragment({
  routes: [
    route('GET /v1/logins/tool', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'use'),
      noStore: true,
      audit: { skip: 'a read' },
      guard: {
        none: 'ids, yes or no and runtime names only; the name a person gave an account leaves for whoever may read a login’s email, and no answer says where a sign-in is kept',
      },
    }),
    route('POST /v1/logins/tool', {
      ...CHANGE,
      capability: cap('fleet', 'configure', { act: STEP_UP_ACTS.loosenConfig }),
      audit: audit(LOGINS_AUDIT.toolLoginAdd),
      guard: {
        none: 'makes an empty slot with a name; nothing is signed in by it, and the passkey is asked first (openLooseningAct)',
      },
      naturallyIdempotent: 'a name that is there already is refused',
    }),
    route('PATCH /v1/logins/tool/:loginId', {
      ...CHANGE,
      capability: cap('fleet', 'configure', { act: STEP_UP_ACTS.loosenConfig }),
      audit: audit(LOGINS_AUDIT.toolLoginEdit),
      guard: {
        none: 'answers the id and what changed; every change but a switch-off asks for the passkey (openLooseningAct)',
      },
      naturallyIdempotent: 'the same name or switch again changes nothing',
    }),
    route('DELETE /v1/logins/tool/:loginId', {
      ...CHANGE,
      capability: cap('fleet', 'configure', { act: STEP_UP_ACTS.loosenConfig }),
      audit: audit(LOGINS_AUDIT.toolLoginRemove),
      guard: { none: 'answers the id alone; the passkey is asked before anything is taken away (openLooseningAct)' },
      naturallyIdempotent: 'an account that is gone is answered as unknown',
    }),
  ],
});
