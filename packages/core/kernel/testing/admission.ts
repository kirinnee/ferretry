import type { Instant } from '@ferretry/std';
import type { Actor } from '../contract/act.ts';
import type { Admission, AdmissionDecision, AdmissionInput } from '../contract/bound.ts';
import type { ApiRequest } from '../contract/http.ts';
import { errorResponse } from '../contract/http.ts';
import type { CarrierKey, HolderId, SessionId } from '../contract/ids.ts';
import type { CallStanding, MemberStanding, ScopedRoute } from '../contract/route.ts';
import type { Arrival, LocalArrival } from '../contract/session.ts';

/** Who a test request comes from. The test host turns it into an arrival, a principal and headers. */
export type TestCaller =
  | { readonly kind: 'owner'; readonly passkey?: (...claim: readonly unknown[]) => boolean }
  | { readonly kind: 'ferret'; readonly id: string }
  | { readonly kind: 'device'; readonly holder: string; readonly capabilities?: readonly string[] }
  | { readonly kind: 'member'; readonly holder: string }
  | { readonly kind: 'guest'; readonly holder: string }
  | { readonly kind: 'warden'; readonly remedies?: readonly string[] }
  | { readonly kind: 'anonymous' };

export const owner = (): TestCaller => ({ kind: 'owner' });
/**
 * The owner holding a fresh passkey proof for whatever a route claims: the stand-in is not Gate, so it answers every claim
 * through `claim` (yes by default), which a test may use to see WHICH act and subject the route claimed.
 */
export const ownerWithPasskey = (claim: (...claim: readonly unknown[]) => boolean = () => true): TestCaller => ({
  kind: 'owner',
  passkey: claim,
});
export const ferret = (id: string): TestCaller => ({ kind: 'ferret', id });
export const device = (holder: string, capabilities?: readonly string[]): TestCaller =>
  capabilities === undefined ? { kind: 'device', holder } : { kind: 'device', holder, capabilities };
export const guest = (holder: string): TestCaller => ({ kind: 'guest', holder });
export const member = (holder: string): TestCaller => ({ kind: 'member', holder });
export const warden = (remedies?: readonly string[]): TestCaller =>
  remedies === undefined ? { kind: 'warden' } : { kind: 'warden', remedies };
export const anonymous = (): TestCaller => ({ kind: 'anonymous' });

/** Only the test host (in the kernel package) makes a local arrival, as only the kernel's listener does in a daemon. */
export function testArrival(caller: TestCaller): Arrival {
  if (caller.kind === 'owner' || caller.kind === 'ferret')
    return { kind: 'local', privileged: caller.kind === 'ferret' } as LocalArrival;
  return { kind: 'carried', carrier: 'relay' as CarrierKey };
}

export function testPrincipal(caller: TestCaller, leaseUntil: Instant): ApiRequest['principal'] {
  if (caller.kind !== 'device' && caller.kind !== 'member' && caller.kind !== 'guest') return undefined;
  return {
    kind: caller.kind,
    holder: caller.holder as HolderId,
    session: `session-${caller.holder}` as SessionId,
    leaseUntil,
  };
}

/** Which credential a test caller presents, in today's words: the owner's admin token, a ferret's session token. */
export type TestTokenClass = 'admin' | 'warden' | 'device' | 'session';

export function tokenClassOf(caller: TestCaller): TestTokenClass | undefined {
  switch (caller.kind) {
    case 'owner':
      return 'admin';
    case 'ferret':
      return 'session';
    case 'device':
      return 'device';
    case 'warden':
      return 'warden';
    default:
      return undefined;
  }
}

/** Today's dispatcher `meetsMinimum`, copied: `operator` admits every credential but a warden's. */
function meetsMinimum(tokenClass: TestTokenClass, minimum: ScopedRoute['minimum']): boolean {
  switch (minimum) {
    case 'none':
    case 'authenticated':
      return true;
    case 'operator':
      return tokenClass !== 'warden';
    case 'admin-token':
      return tokenClass === 'admin';
  }
}

/** The stand-in's standing: who called. Gate's real standing replaces it when the real Gate is passed. */
export interface StandInStanding {
  readonly caller: TestCaller;
}

/**
 * The Admission stand-in (§7.8: "the real Gate when available, else a stand-in behind the Admission port"). It is a
 * narrow, deny-by-default reading of today's descriptor questions, enough to test a plugin's own behaviour: it is
 * NOT Gate and proves no Gate guarantee. `minimum: 'none'` admits anyone; otherwise an anonymous caller is `401`;
 * `caller: 'person'` refuses a ferret (`403 owner_only`); the minimum is today's `meetsMinimum` over the caller's
 * token class (`admin-token` is the owner only, `operator` refuses only a warden); a warden needs the route's
 * `wardenRemedy` in its remedies; `privilegedOnly` needs a privileged
 * local arrival; a device needs the route's capability in its list when it was given one.
 */
export function standInAdmission(callerOf: (request: ApiRequest) => TestCaller): Admission {
  const refuse = (status: number, message: string, code: string): AdmissionDecision<never> => ({
    outcome: 'refused',
    response: errorResponse(status, message, code),
  });
  const decide = (request: ApiRequest, d: ScopedRoute): AdmissionDecision<CallStanding> => {
    const caller = callerOf(request);
    const tokenClass = tokenClassOf(caller);
    const belowMinimum = (): AdmissionDecision<never> =>
      refuse(403, `the presented credential may not use ${request.method} ${request.path}`, 'forbidden');
    const actor: Actor = caller.kind === 'warden' ? 'warden' : caller.kind === 'ferret' ? 'ferret' : 'owner-tools';
    const admitted = {
      outcome: 'admitted',
      standing: {
        caller,
        ...(caller.kind === 'owner' && caller.passkey !== undefined ? { claimFreshStepUp: caller.passkey } : {}),
      } as CallStanding,
      actor,
    } as const;
    if (caller.kind === 'warden') {
      if (d.wardenRemedy === undefined || !(caller.remedies ?? []).includes(d.wardenRemedy))
        return refuse(403, 'A warden may not act here.', 'forbidden');
      if (!meetsMinimum('warden', d.minimum)) return belowMinimum();
      return admitted;
    }
    if (caller.kind === 'member' || caller.kind === 'guest') return belowMinimum();
    if (d.minimum === 'none') return admitted;
    if (caller.kind === 'anonymous') return refuse(401, 'Sign in first.', 'unauthorized');
    if (d.caller === 'person' && caller.kind === 'ferret')
      return refuse(
        403,
        `Only the owner may do this.${d.ferretDoor === undefined ? '' : ` ${d.ferretDoor}`}`,
        'owner_only',
      );
    if (tokenClass === undefined || !meetsMinimum(tokenClass, d.minimum)) return belowMinimum();
    if (
      d.privilegedOnly === true &&
      !(request.arrival.kind === 'local' && request.arrival.privileged) &&
      caller.kind !== 'owner'
    )
      return refuse(403, 'This is only served on the privileged local listener.', 'forbidden');
    if (caller.kind === 'device' && d.capability !== undefined && caller.capabilities !== undefined) {
      const needed = `${d.capability.capability}.${d.capability.axis}`;
      if (!caller.capabilities.includes(needed) && !caller.capabilities.includes(d.capability.capability))
        return refuse(403, `This device may not ${d.capability.axis} ${d.capability.capability}.`, 'capability_denied');
    }
    return admitted;
  };
  return {
    admit: (input: AdmissionInput & { readonly table: 'route' | 'socket' | 'tool' }) =>
      decide(input.request, input.descriptor),
    judgeRootWrite: input => {
      const caller = (input.standing as StandInStanding | undefined)?.caller;
      if (caller?.kind === 'owner') return true;
      return (
        caller?.kind === 'device' &&
        caller.capabilities !== undefined &&
        (caller.capabilities.includes(`${input.capability}.configure`) ||
          caller.capabilities.includes(input.capability))
      );
    },
    admitMember: (input: AdmissionInput & { readonly table: 'member' }) => {
      const caller = callerOf(input.request);
      if (
        (caller.kind !== 'member' && caller.kind !== 'guest') ||
        (caller.kind === 'guest') !== (input.descriptor.member === 'guest')
      )
        return refuse(403, 'Member routes are for members.', 'forbidden') as AdmissionDecision<MemberStanding>;
      return { outcome: 'admitted', standing: { caller } as unknown as MemberStanding, actor: 'owner-tools' as const };
    },
    readmit: (request, descriptor) => decide(request, descriptor).outcome === 'admitted',
    // The stand-in shows every package; Gate's real projection (§9.6) is Gate's to test.
    inventory: (_request, entries) => entries,
  };
}
