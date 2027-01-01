import type { z } from 'zod';
import type { ApiRequest, ApiResponse, RouteParameters } from './http.ts';
import type { CapabilityAxis, PolicyRef } from './policy.ts';
import type { OnceStamp } from './once.ts';

/**
 * The least credential class that may reach a route, weakest first (today's `CredentialMinimum`, unchanged):
 * `none` (no token; a `wardenRemedy` overrides it), `authenticated` (any credential this daemon issued, the warden
 * included), `operator` (admin token or a device acting as the operator; never the warden), `admin-token` (the host's
 * own admin token only).
 */
export type CredentialMinimum = 'none' | 'authenticated' | 'operator' | 'admin-token';

/** Whether a ferret may make this call (`any`) or only a person (`person`). Required, no default (today's `RouteCaller`). */
export type RouteCaller = 'person' | 'any';

/** Today's `CapabilityDemand`: the operator's narrower question, asked only after the others pass. */
export interface CapabilityDemand {
  readonly capability: PolicyRef<'capability'>;
  readonly axis: CapabilityAxis;
  /** Only takes away: grant and unlock still asked, never a per-act passkey. */
  readonly narrowing?: true;
  /**
   * Asked as a `configure` grant, but a PASSKEY only where a plain `use` would be: with the per-act confirmation off the
   * grant (daemon-wide and the device's own) still has to hold and nothing else is asked. Only the doors that START a
   * ferret say so, and the one door that makes a password the owner has just confirmed (accounts: make a password); it
   * never takes the grant away.
   */
  readonly promptsAsUse?: true;
  /**
   * The grant must be HELD (daemon-wide and the device's own), and nothing else: never a passkey, and the handler is given no
   * grants. It is how a door says "a device that only reads and chats may not" without changing what the owner's full device or
   * the host is asked: the call looks to the handler exactly as it did before the demand was there. Only the agenda's answer
   * doors say so; one test pins the exact list of routes.
   */
  readonly grantOnly?: true;
  /**
   * What a device that only reads and chats is told at a `grantOnly` door, when the common words ("Answer on another one") name
   * the wrong act. Words only: it changes nothing a device may do.
   */
  readonly limitedWords?: string;
  /** What a refusal calls the thing, when the capability's own name ("the secret store") is not what the person sees at this door. Words only. */
  readonly noun?: string;
  /**
   * THE HANDLER ASKS THE PASSKEY ITSELF, bound to one staged subject (the owner's value reveal): admission asks and spends
   * NO generic step-up for it, so the browser's first and only prompt is the subject-bound one. The grants (daemon-wide and
   * the device's own), the device and the unlock are still asked, and a caller with no device is still refused. It never
   * removes a proof: the handler's `claimFreshStepUp(act, subject)` is mandatory and no build skips it.
   */
  readonly boundProof?: true;
  /**
   * The act the passkey this route asks for is proved FOR (`STEP_UP_ACTS`): the first `403 grant_step_up_required` names it, so
   * the carrier proves the passkey stamped with it and the route can claim exactly that proof (an import's `loosen-config`).
   * Only names the act; whether the route asks for a step-up at all is still the demand's own rule.
   */
  readonly act?: PolicyRef<'step-up-act'>;
}

/** One of the two required additions (§7.1): what this route records in the audit log, or a reviewed reason not to. */
export type AuditDeclaration = { readonly record: PolicyRef<'audit'> } | { readonly skip: string };

/**
 * The other required addition (§7.3): `secrets` when the body may show pane, page or vault-derived text (the body is
 * built inside one `Redaction.read` and the dispatcher attaches `late`), or a reviewed reason it cannot.
 */
export type GuardDeclaration = 'secrets' | { readonly none: string };

/** The least a router needs (today's `RoutePattern`, unchanged). */
export interface RoutePattern {
  /** Named composition exception: higher values precede specificity. */
  readonly precedence?: number;
  readonly method: string;
  /** Literal segments, `:name` captures and a trailing `*name` catch-all. */
  readonly path: string;
  /** Synchronous; false = not in the table for this request (answers as an unrouted path). */
  readonly available?: () => boolean;
}

/**
 * The descriptor every route, socket and agent tool carries: today's `ScopedRoute`, field for field, plus `audit`
 * and `guard` (§7.1). The fields answer independent questions on purpose; nothing is merged.
 */
export interface ScopedRoute extends RoutePattern {
  readonly minimum: CredentialMinimum;
  readonly caller: RouteCaller;
  /** A person route's pointer for a ferret, added to the owner-only refusal. */
  readonly ferretDoor?: string;
  /** Must have ARRIVED over a privileged carrier (the privileged local listener). */
  readonly privilegedOnly?: true;
  /** Served before the device has unlocked (first passkey, the unlock itself, the inventory read). */
  readonly unlockExempt?: true;
  /**
   * `'worker'`: a route ONLY a registered worker machine may call (its link). A worker session is admitted on a route
   * declaring this and refused on every other; a route declaring this refuses every other caller, and asks no unlock (a
   * worker holds no passkey). Absent = not a worker route, so a worker is refused: the gate fails closed.
   */
  readonly principal?: 'worker';
  /** Absent = ungoverned, not unguarded. */
  readonly capability?: CapabilityDemand;
  /** Ungoverned route with one governed act: the boundary derives `governance` for the handler. */
  readonly consultsGrants?: true;
  /** Absent = no warden may act here. Overrides `minimum: 'none'`. */
  readonly wardenRemedy?: PolicyRef<'remedy'>;
  readonly audit: AuditDeclaration;
  readonly guard: GuardDeclaration;
}

/** Today's `ApiRoute` fields beyond the scope, as declared (no handler). */
export interface RouteResponseFlags {
  /** May carry credentials, working-tree bytes, or a live feed whose value is freshness. */
  readonly noStore?: boolean;
  /** Opt-in, audited to hold no secret (BREACH). */
  readonly compress?: true;
  /**
   * Opt-in, audited: a client may keep this read's answer in the device's sealed store, so the next open can draw it
   * before the daemon answers. Only a `GET` whose body holds no secret; absent, the answer lives in memory for the
   * page alone.
   */
  readonly keep?: true;
}

/** See {@link RouteDescriptor.idempotent}. */
export interface IdempotentRoute {
  /**
   * Where this route's exactly-once record lives (CORE-6d; the rules are `contract/once.ts`). `'store'`: the route's data is
   * in a worker-db store, so the handler passes `call.once` to that store's `mutate` and the id is recorded in the SAME
   * transaction as the effect; the kernel keeps no receipt. `'kernel'`: any other store, so the kernel keeps its own
   * receipt (a handler that changed state must not then answer 4xx: a 4xx releases the id).
   */
  readonly via: 'store' | 'kernel';
  /** How long a receipt is kept, in hours; default 24. */
  readonly windowHours?: number;
  /** The read route (`'GET /v1/…'`) a client calls after `409 outcome_unknown`. */
  readonly reconcile: string;
}

/** What a manifest declares for one route: the full descriptor, no handler. */
export interface RouteDescriptor extends ScopedRoute, RouteResponseFlags {
  /** Served only on a public listener, never on the API listener or inside a sealed session. */
  readonly door?: 'public';
  /**
   * ONLY A FERRET CALLS THIS ROUTE, and why: its handler refuses every other caller (`ferret_only`), so no page ever calls it. It stays out of the
   * contract number (`surfaceOf`, scripts/gen/lib/hashes.ts), by which an open page knows that it is too old for its daemon. Left out on every other
   * route, never written as false: a row over all manifests holds that, the refusal, and that no app names the address.
   */
  readonly ferretOnly?: string;
  /**
   * A non-GET route's repeat rule (CORE-6b, one model in CORE-6d: docs/exactly-once.md), optional until CORE-8 fails a
   * non-GET route with neither this nor `naturallyIdempotent` (a route names one, never both). The id is recorded per
   * `via` for `windowHours` (default 24; agenda answers 168), only a 2xx or an unknown outcome is kept for it, and a client
   * that gets `409 outcome_unknown` calls `reconcile` (a READ route's key, `'GET /v1/…'`) instead of sending a new id.
   */
  readonly idempotent?: IdempotentRoute;
  /**
   * The route repeats harmlessly, and this says why. A route that dedupes in its OWN ledger (Ferrets' start, move, handover
   * and send) declares this and names that ledger in the reason; it is not converted to `idempotent`. See
   * {@link RouteDescriptor.idempotent}.
   */
  readonly naturallyIdempotent?: string;
}

/**
 * What Gate puts on every admitted call. Empty here on purpose: the kernel carries it and never reads it. Gate's
 * contract fills it by declaration merging (`declare module '@ferretry/kernel/contract' { interface CallStanding
 * { … } }`) with today's `RouteContext` fields: `actor`, `credential`, `wardenRemedy`, `governance`, `presentation`,
 * `spendStepUp`, `spendFreshStepUp`, `claimFreshStepUp`, `claimStoredProof`. A handler cannot mint any of it.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled by Gate's contract through declaration merging.
export interface CallStanding {}

/**
 * THE CARD OF A DOOR THAT HAS MORE TO SAY than an address and a body: who reads it decides on what stands here. The reason of the ferret and the
 * call as it was sent still stand on it, each in a part of its own.
 */
export interface OwnCard {
  /** One line: who asks for what. */
  readonly title: string;
  /** What a press does, in our words alone: nothing of the ferret's, for this part is drawn with links and marks. */
  readonly why: string;
  /** Drawn as written, whole, before the general parts. */
  readonly parts: readonly { readonly name: string; readonly body: string }[];
  readonly yes: 'Start';
  readonly no: 'Not now';
  /**
   * The kind of thing asked for. A ferret has ONE open question of a kind: a newer one takes its place. It goes with its ferret too, also with
   * one that has only ended, for nobody waits for it any more.
   */
  readonly kind: string;
  /** What the lead of the ferret that asks is told, once, when the question stands. */
  readonly leadHears: string;
}

/**
 * A no that is a plain answer (`{refused: "…"}` with a 200) and that a person's own call would not get. The door says so with
 * {@link CallContext.wouldPass}, and a ferret is offered the way to ask, as for a 403 (docs/bypass.md).
 */
export interface PersonWouldPass {
  /** What the owner reads, when the general card would not say it: see {@link OwnCard}. */
  readonly card?: OwnCard;
  /** The act as the end of "wren asks …": `to run “gh label delete old”`. */
  readonly act: string;
  /** What a yes means, in one sentence. */
  readonly words?: string;
  /**
   * What the person who presses Allow must hold. It is asked of THEIR call, as at a door that only a person may use: their grants, the unlock and
   * the passkey of their device.
   */
  readonly capability: CapabilityDemand;
  /**
   * What the yes does, once, behind that question; it is handed the call of the person. It lives in memory alone: no address, header or body
   * leads here. It writes its own line in the security log. `{refused, gone: true}`: what was asked about is not there any more, so the question goes.
   */
  readonly run: RouteHandler;
  /** The longest sentence the client of this door takes: the refusal is cut before the line that asks is. */
  readonly longest: number;
}

/** The handler's context: the request, its raw params, and Gate's standing (today's `RouteContext`, §7.1). */
export type CallContext<Standing extends object = CallStanding> = {
  /** Said by a door that answers `{refused}`: the same call by a person would go through. Nothing else changes. */
  readonly wouldPass?: (yes: PersonWouldPass) => void;
  readonly request: ApiRequest;
  /** Path parameters, RAW. Decode with `decodeParameter`. */
  readonly params: RouteParameters;
  /** Set only on a `via: 'store'` route: the stamp to hand the store's `mutate` (`requestStamp`). */
  readonly once?: OnceStamp;
} & Readonly<Standing>;

export type RouteHandler<Standing extends object = CallStanding> = (
  call: CallContext<Standing>,
) => Promise<ApiResponse>;

/** A mounted route: descriptor plus handler (today's `ApiRoute`). The kernel builds these from manifest + half. */
export interface ApiRoute<Standing extends object = CallStanding> extends RouteDescriptor {
  handle: RouteHandler<Standing>;
}

/**
 * A member route (today's `SharedRoute`, field for field; §7.1). A separate table, served only to a `member`
 * standing on a member session, never to a device.
 */
export interface MemberRouteDescriptor extends RoutePattern {
  /** `key`: the member's key alone (join, unlock, passkeys in the 10-minute window, R606); `unlocked`: an unlocked member session; `guest`: a public-registry guest only. */
  readonly member: 'key' | 'unlocked' | 'guest';
  /** Re-reads the member's grant for the registry named in the path on every request (R617). */
  readonly registry?: 'path';
  /** Member answers are no-store (R619). */
  readonly noStore: true;
  readonly audit: AuditDeclaration;
  readonly guard: GuardDeclaration;
  /** The body this route parses, when it takes one. Part of the member-surface hash (§9.6), so a change to it moves that hash. */
  readonly request?: z.ZodType;
  /** The body this route answers, when it has a schema. Part of the member-surface hash (§9.6). */
  readonly response?: z.ZodType;
}

/** Filled by Gate's contract like {@link CallStanding}: the member standing a member handler reads. */
// biome-ignore lint/suspicious/noEmptyInterface: filled by Gate's contract through declaration merging.
export interface MemberStanding {}

export type MemberCallContext<Standing extends object = MemberStanding> = {
  readonly request: ApiRequest;
  readonly params: RouteParameters;
} & Readonly<Standing>;

export type MemberRouteHandler<Standing extends object = MemberStanding> = (
  call: MemberCallContext<Standing>,
) => Promise<ApiResponse>;

export interface MemberRoute<Standing extends object = MemberStanding> extends MemberRouteDescriptor {
  handle: MemberRouteHandler<Standing>;
}

/** Splits `'GET /v1/board'` into method and path. Throws on a malformed key (manifests are checked at load). */
export function parseRouteKey(key: string): { readonly method: string; readonly path: string } {
  const match = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S*)$/.exec(key);
  if (match === null) throw new TypeError(`route key "${key}" is not "<METHOD> /path"`);
  return { method: match[1] as string, path: match[2] as string };
}
