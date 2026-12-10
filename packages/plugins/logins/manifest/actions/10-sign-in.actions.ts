/** The sign-in flows: one per harness (no shared abstraction), and the Claude 1-year token login (P2). */
import { appAction, route } from '@ferretry/kernel/manifest';
import { audit, cap } from '@ferretry/core-gate/contract';
import { LOGINS_AUDIT } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    // The sign-in flow (today's fleet-login.ts): one flow per harness, no shared abstraction.
    route('POST /v1/logins/sign-in', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.signIn),
      guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
    }),
    route('GET /v1/logins/sign-in/:flowId', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: { skip: 'a read of a flow the person started; not recorded today' },
      guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
    }),
    route('POST /v1/logins/sign-in/:flowId', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.signInAnswer),
      guard: { none: 'the code or address a person brings back goes to the harness child and is kept nowhere' },
    }),
    route('DELETE /v1/logins/sign-in/:flowId', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.signInCancel),
      guard: { none: 'a flow state names a verification URL and a device code, which authorize nothing alone' },
      naturallyIdempotent:
        'cancel ends the flow; cancelling an ended flow answers the same ended flow and changes nothing',
    }),

    // The Claude 1-year token login (P2): `claude setup-token` on a private pty. The person starts it (a link comes back)
    // and brings one code back; the token goes from the child to the Vault and into no answer, log or audit line.
    route('POST /v1/logins/:loginId/token/start', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.tokenStart),
      guard: { none: 'the answer is a sign-in link, which authorizes nothing alone; the token is never in it' },
    }),
    route('POST /v1/logins/:loginId/token/code', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('fleet', 'configure'),
      noStore: true,
      audit: audit(LOGINS_AUDIT.tokenCode),
      guard: {
        none: 'the code a person brings back goes to the child and is kept nowhere; the token is filed in the Vault, never answered',
      },
    }),
  ],
  app: [appAction('login.sign-in', { on: 'daemon', label: 'Sign in', calls: 'POST /v1/logins/sign-in' })],
});
