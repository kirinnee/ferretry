/** Scroll back: the chat's rows before the ones it holds, and one whole record, both read from the Tail's log. */
import { route } from '@ferretry/kernel/manifest';
import { FERRET, FLEET_USE, fragment, READ, SECRETS } from '../kit.ts';

export default fragment({
  routes: [
    // The same guard as the transcript page: `fleet.use`, any caller kind, built inside one `Redaction.read` so a secret
    // added after the row was stored is masked too. Nothing is held on a device (`noStore`): a page of old rows is read afresh.
    route('GET /v1/ferrets/:ferretId/conversation-rows', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
    route('GET /v1/ferrets/:ferretId/conversation-around', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
    route('GET /v1/ferrets/:ferretId/conversation-rows/:recordId', { ...FERRET, ...FLEET_USE, ...READ, ...SECRETS }),
  ],
});
