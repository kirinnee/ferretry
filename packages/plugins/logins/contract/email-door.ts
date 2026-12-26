/**
 * WHO MAY READ A LOGIN'S EMAIL, decided at the door where an answer leaves (owner decision 2026-12-26, dominik's rule).
 *
 * The email is a PERSON's: it goes to the owner at this computer and to a paired device whose grants hold `fleet.configure`.
 * A ferret, a limited device (`fleet.use` only), a connector, the Warden and any caller this function cannot name are sent the
 * short name instead ("Claude · work"), with the `email` field LEFT OUT. Closed by default: a missing fact is "no".
 *
 * AT THE DOOR, NOT IN THE SERVICE. The list inside the daemon keeps the email (it tells twins apart and words the sign-out
 * question); every route that answers a login passes the answer through {@link atTheDoor} before it leaves.
 *
 * `grantOnly`: the grant must be HELD, never a passkey asked, because reading a name is not an act. A device that is locked
 * still reaches this route the way it does today (the route's own `fleet.use` gate); this adds nothing for it.
 */
import {
  type ApiActor,
  type AuthenticatedCredential,
  type CallerGovernance,
  type CapabilityPresentation,
  callerIsAgent,
  cap,
} from '@ferretry/core-gate/contract';
import { type ApiRequest, arrivedOnHost } from '@ferretry/kernel/contract';
import type { LoginList, LoginView } from './wire.ts';

/** The facts of a call this rule reads, and nothing else: so a test can hand it exactly these. */
export interface EmailCall {
  readonly request: ApiRequest;
  readonly credential?: AuthenticatedCredential;
  readonly actor?: ApiActor;
  readonly presentation?: CapabilityPresentation;
  readonly governance?: CallerGovernance;
}

const HOLDS_CONFIGURE = cap('fleet', 'configure', { grantOnly: true });

/** True for the owner at the computer, or a paired device whose grant holds `fleet.configure`; false for everyone else. */
export function mayReadEmail(call: EmailCall | undefined): boolean {
  if (call === undefined) return false;
  const credential = call.credential;
  if (credential === undefined || callerIsAgent(credential, call.actor)) return false;
  // A delegated connector arrives with its own mark; it is never a person reading a name.
  if (call.presentation?.connector !== undefined) return false;
  if (credential.tokenClass === 'admin') return arrivedOnHost(call.request, call.presentation?.adminToken === true);
  if (credential.tokenClass !== 'device') return false;
  // `undefined` governance is a door that hands none: no.
  return call.governance?.decide(HOLDS_CONFIGURE).allowed === true;
}

/** A label that IS the address (an older copy made one of it, trimmed, in any case) counts as no label; one a person typed stays. */
export const labelBesidesEmail = (label: string | undefined, email: string | undefined): string | undefined =>
  label !== undefined && email !== undefined && label.trim().toLowerCase() === email.trim().toLowerCase()
    ? undefined
    : label;

/**
 * One login with its email taken off. A sentence made in the daemon never holds the address (it is stored in proposals that others read
 * later), so the field is all there is to take off. A label that IS the address (an older copy made one of it) goes too; a label a
 * person typed stays.
 */
export function withoutEmail(view: LoginView): LoginView {
  const { email, ...rest } = view;
  if (email === undefined) return view;
  if (labelBesidesEmail(rest.label, email) !== undefined || rest.label === undefined) return rest;
  const { label: _label, ...unlabelled } = rest;
  return unlabelled;
}

/** What the caller may be told of one login. */
export function loginAtTheDoor(call: EmailCall | undefined, view: LoginView): LoginView {
  return mayReadEmail(call) ? view : withoutEmail(view);
}

/** What the caller may be told of the list. */
export function listAtTheDoor(call: EmailCall | undefined, list: LoginList): LoginList {
  return mayReadEmail(call) ? list : { ...list, logins: list.logins.map(withoutEmail) };
}
