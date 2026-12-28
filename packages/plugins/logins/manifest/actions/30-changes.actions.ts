/**
 * One login changed (today's reviewed `credential.*` changes; Logins stages and applies its own `config/logins/<id>.yaml`).
 * Staging holds the change and says what applying it does; applying runs exactly that.
 */
import { route } from '@ferretry/kernel/manifest';
import { audit, cap, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { LOGINS_AUDIT } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('POST /v1/logins/changes', {
      minimum: 'operator',
      caller: 'any',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.changeStage),
      guard: { none: 'a staged change names an intent and secret NAMES; a raw secret is refused, no value is held' },
    }),
    route('POST /v1/logins/changes/:changeId/apply', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure', { act: STEP_UP_ACTS.loosenConfig }),
      noStore: true,
      audit: audit(LOGINS_AUDIT.changeApply),
      guard: { none: 'an outcome of writes; it carries no token, only a login as the list shows it' },
      naturallyIdempotent: 'the first apply consumes the staged change; a repeat finds it gone and applies nothing',
    }),
    route('DELETE /v1/logins/changes/:changeId', {
      minimum: 'operator',
      caller: 'person',
      // A NARROWING: giving a change back only closes it, so the grant and the device are asked but no passkey is: a
      // cancelled passkey window must not open the next one.
      capability: { ...cap('fleet', 'configure'), narrowing: true },
      noStore: true,
      audit: audit(LOGINS_AUDIT.changeDiscard),
      guard: { none: 'the answer says only that the change is no longer held; it carries no login and no key' },
      naturallyIdempotent:
        'a change already applied, expired, discarded or never held is answered the same: nothing is held',
    }),
  ],
});
