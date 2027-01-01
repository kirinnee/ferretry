import type { Admission, AdmissionDecision, OutputGuard } from '../contract/bound.ts';
import { compressed, type ResponseCompressor } from './compression.ts';
import { WITHHELD_SENTENCE } from '../contract/bound.ts';
import type { Actor } from '../contract/act.ts';
import type {
  ApiRequest,
  ApiResponse,
  PlainApiResponse,
  PublishedApiResponse,
  RouteParameters,
} from '../contract/http.ts';
import { ApiError, arrivedLocal, errorResponse } from '../contract/http.ts';
import { BodyTooLargeError } from '../contract/body.ts';
import type { PluginId } from '../contract/ids.ts';
import { PUBLIC_DOOR_PLUGINS } from '../contract/ports/public-door.ts';
import type {
  CallContext,
  MemberRouteDescriptor,
  MemberCallContext,
  MemberRouteHandler,
  PersonWouldPass,
  RouteDescriptor,
  RouteHandler,
  ScopedRoute,
} from '../contract/route.ts';
import type { SocketAccept, SocketDescriptor, SocketUpgradeDecision } from '../contract/socket.ts';
import { SOCKET_CLOSES } from '../contract/socket.ts';
import type { Bypass } from './bypass/bypass.ts';
import { doorOf } from './bypass/doors.ts';
import type { TurnedBack } from './bypass/open.ts';
import { DEFAULT_ACTOR, runInCall } from './call-scope.ts';
import { ferretOfStanding } from './config/agent.ts';
import {
  type FailureNote,
  failureResponse,
  isPublishedResponse,
  methodNotAllowedResponse,
  noStore,
  pluginFailedResponse,
  publishResponse,
  skeletonResponse,
  storeDamagedResponse,
  unknownRouteResponse,
  withVersion,
} from './responses.ts';
import type { RefusalNote } from './refusal-log.ts';
import { orderRoutesBySpecificity, Router } from './router.ts';
import { PublicRouter } from './public-router.ts';
import { callerOf, ONCE_CODES } from '../contract/once.ts';
import type { ExactlyOnce } from './receipts/exactly-once.ts';
import type { SliceLog } from './pacer.ts';
import { timedRoute, type WorkFeed } from './work-feed.ts';

/** How one plugin is serving right now. Read on every call, so a failure or damage after mount is honoured. */
export type Serving =
  | { readonly kind: 'serving' }
  | { readonly kind: 'skeleton' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'damaged'; readonly files: readonly string[] };

export interface Owner {
  readonly plugin: PluginId;
  readonly title: string;
  serving(): Serving;
}

export interface MountedRoute extends RouteDescriptor {
  readonly owner: Owner;
  readonly handle?: RouteHandler;
}

export interface MountedSocket extends SocketDescriptor {
  readonly owner: Owner;
  readonly accept?: SocketAccept;
}

export interface MountedMemberRoute extends MemberRouteDescriptor {
  readonly owner: Owner;
  readonly handle?: MemberRouteHandler;
}

export interface DispatchBindings {
  /** Bound after build (§7.6 step 5). Undefined = fail closed for everything but `minimum: 'none'` without a remedy. */
  admission(): Admission | undefined;
  /** The files that cannot be read, where they are why there is no admission. Absent or empty: there is another reason. */
  readonly admissionDamage?: () => readonly string[];
  /** Undefined, a throw or a damaged Vault: a `guard: 'secrets'` body is withheld. */
  outputGuard(): OutputGuard | undefined;
  readonly version: string;
  /** The build named in every conditional tag (version and executable identity); default: the version. */
  readonly build?: string;
  /** Gzips an opted-in answer (`compress: true`); absent, every answer is plain. */
  readonly compressor?: ResponseCompressor;
  /**
   * Told of every call refused before its handler ran (admission said no, was missing or threw, a member asked for
   * the main table). The host turns it into one `warn` line; a throw here never changes the answer.
   */
  readonly refused?: (note: RefusalNote) => void;
  /**
   * Told of every handler throw that became a 5xx, so the daemon log says why (a bare 500 told the caller nothing and
   * the log nothing either). The host turns it into one `error` line; a throw here never changes the answer.
   */
  readonly failed?: (note: FailureNote) => void;
  /** Hears each served route, by template, with its wall time ({@link WorkFeed}); absent: nothing is measured. */
  readonly work?: WorkFeed;
  /**
   * The receipts of `idempotent` routes (CORE-6b). Absent, a call to such a route is refused `503` before its handler
   * runs: a repeat could not be told from a second request.
   */
  readonly receipts?: ExactlyOnce;
  /** Times each handler's synchronous prologue, so a slice over 100 ms is logged with its route; absent: untimed. */
  readonly slices?: SliceLog;
  /** The way past a no (docs/bypass.md): hears every refusal a ferret gets and adds the line that asks the owner. Absent: refusals go as they are. */
  readonly bypass?: Pick<Bypass, 'offer'>;
  /** Who of the ferrets goes through an open door (docs/bypass.md). Absent: every door that is a person's stays shut for a ferret. */
  readonly turnedBack?: TurnedBack;
}

/**
 * What admission is asked about a path no route claims, so an unauthenticated caller cannot map the private surface
 * by watching 404 turn into 405 (today's order: unknown-route answers only after authentication succeeds).
 */
const UNROUTED: Omit<ScopedRoute, 'method' | 'path'> = Object.freeze({
  minimum: 'authenticated',
  caller: 'any',
  audit: { skip: 'an unrouted path records nothing' },
  guard: { none: 'an unrouted answer names only the method and path the caller sent' },
});

const ADMISSION_UNAVAILABLE = (): PlainApiResponse =>
  errorResponse(503, 'The daemon cannot check who is calling right now, so it refuses.', 'admission_unavailable');

/** The same refusal where admission is missing: a caller on this machine is told which file to put right, nobody else is. */
const admissionMissing = (bindings: DispatchBindings, request: ApiRequest): PlainApiResponse => {
  const files = arrivedLocal(request) ? (bindings.admissionDamage?.() ?? []) : [];
  return files.length === 0
    ? ADMISSION_UNAVAILABLE()
    : errorResponse(
        503,
        `The daemon can let nobody in: it cannot read ${files.join(', ')}. Its log says why. The owner of this computer puts the file right, then restarts the daemon.`,
        'admission_unavailable',
      );
};

/**
 * A route `minimum: 'none'` without a warden remedy is the only thing served while admission is missing (§7.1). A route
 * declaring a `principal` is never one of them: only Gate can tell a worker from anyone else, so without it the call
 * fails closed (`minimum: 'none'` does not make a worker route public).
 */
const servableWithoutAdmission = (descriptor: ScopedRoute): boolean =>
  descriptor.minimum === 'none' && descriptor.wardenRemedy === undefined && descriptor.principal === undefined;

/** The withheld answer `late` chooses when a hold began after the body was built (§7.3). */
const withheld = (): PlainApiResponse => errorResponse(409, WITHHELD_SENTENCE, 'withheld');

/** Says one refused call to the host's refusal log, if it listens. Never throws: the refusal is already decided. */
function noteRefusal(
  bindings: DispatchBindings,
  table: RefusalNote['table'],
  route: string | undefined,
  request: ApiRequest,
  response: ApiResponse,
): void {
  try {
    bindings.refused?.({ table, method: request.method, route, request, response });
  } catch {
    // The log is the host's; the answer stands.
  }
}

/** Says one handler failure to the host's log, if it listens. A typed refusal below 500 is not a failure. Never throws. */
function noteFailure(
  bindings: DispatchBindings,
  table: FailureNote['table'],
  descriptor: { readonly method: string; readonly path: string; readonly guard?: unknown },
  error: unknown,
): void {
  if (error instanceof ApiError && error.status < 500) return;
  try {
    bindings.failed?.({
      table,
      method: descriptor.method,
      route: descriptor.path,
      error,
      secretGuarded: descriptor.guard === 'secrets',
    });
  } catch {
    // The log is the host's; the answer stands.
  }
}

function admit(
  bindings: DispatchBindings,
  table: 'route' | 'socket' | 'tool',
  descriptor: ScopedRoute,
  request: ApiRequest,
  params: ReadonlyMap<string, string>,
  /** The route as the log names it: the declared template, or `null` for a path no route claims (never the caller's text). */
  route: string | null = descriptor.path,
  /** A ferret's own credential goes through although the route is a person's. */
  open = false,
): AdmissionDecision {
  const named = route ?? undefined;
  const refuse = (response: PlainApiResponse): AdmissionDecision => {
    noteRefusal(bindings, table, named, request, response);
    return { outcome: 'refused', response };
  };
  const admission = bindings.admission();
  if (admission === undefined) {
    return request.arrival.kind !== 'delegated' && servableWithoutAdmission(descriptor)
      ? { outcome: 'admitted', standing: {}, actor: DEFAULT_ACTOR }
      : refuse(admissionMissing(bindings, request));
  }
  try {
    const decision = admission.admit({ table, descriptor, request, params, ...(open ? { open } : {}) });
    if (decision === undefined || decision === null) return refuse(ADMISSION_UNAVAILABLE());
    if (decision.outcome === 'refused') noteRefusal(bindings, table, named, request, decision.response);
    return decision;
  } catch {
    return refuse(ADMISSION_UNAVAILABLE());
  }
}

/** The refusal for a plugin that is not serving, or undefined when it is. */
export function notServing(owner: Owner): PlainApiResponse | undefined {
  const serving = owner.serving();
  switch (serving.kind) {
    case 'serving':
      return undefined;
    case 'skeleton':
      return skeletonResponse(owner.title);
    case 'failed':
      return pluginFailedResponse(owner.title);
    case 'damaged':
      return storeDamagedResponse(owner.title, serving.files);
  }
}

/** A body that can be read again: a refused call is kept as it was sent, also when its door has read it already. */
function readAgain(request: ApiRequest): ApiRequest {
  let read: string | undefined;
  return {
    ...request,
    text: async limit => {
      if (read === undefined) read = await request.text(limit);
      else if (limit !== undefined && Buffer.byteLength(read) > limit) throw new BodyTooLargeError(limit);
      return read;
    },
  };
}

/** The door as a yes goes through it: a person's alone, behind the right its handler named, and what runs is what that handler gave. */
const letThrough = (route: MountedRoute, yes: PersonWouldPass): MountedRoute => ({
  ...route,
  caller: 'person',
  capability: yes.capability,
  audit: { skip: 'what a yes runs writes its own line' },
  handle: yes.run,
});

/** The handler's synchronous part, timed under its route when the host keeps a slice log. */
function prologue<T>(bindings: DispatchBindings, route: RouteDescriptor | MemberRouteDescriptor, call: () => T): T {
  return bindings.slices === undefined ? call() : bindings.slices.route(`${route.method} ${route.path}`, call);
}

/**
 * Runs one admitted handler and attaches the final check (§7.3). For a `guard: 'secrets'` route the stamp is taken
 * before the body is built, and the `late` the dispatcher attaches only CHOOSES, synchronously, between the
 * already-masked body and the fixed withheld sentence, from `OutputGuard` state: no await, no vault, no masking.
 */
async function run(
  bindings: DispatchBindings,
  table: 'route' | 'member',
  descriptor: RouteDescriptor | MemberRouteDescriptor,
  build: () => Promise<ApiResponse>,
  owner?: Owner,
  /** What the dispatcher decides about the built answer before its final check (a route's compression). */
  prepare?: (built: ApiResponse) => Promise<ApiResponse>,
): Promise<ApiResponse> {
  const policy = <R extends ApiResponse>(response: R): R =>
    withVersion(descriptor.noStore === true ? noStore(response) : response, bindings.version);
  const unavailable = (): PlainApiResponse | undefined => {
    const refusal = owner === undefined ? undefined : notServing(owner);
    return refusal !== undefined && table === 'route' && 'door' in descriptor && descriptor.door === 'public'
      ? unknownRouteResponse(descriptor.method, descriptor.path)
      : refusal;
  };
  const guarded = descriptor.guard === 'secrets';
  const guard = guarded ? bindings.outputGuard() : undefined;
  let stamp: ReturnType<OutputGuard['stamp']> | undefined;
  if (guarded) {
    try {
      stamp = guard?.stamp();
    } catch {
      stamp = undefined;
    }
    if (stamp === undefined) return policy(withheld());
  }
  let built: ApiResponse;
  try {
    built = await build();
  } catch (error) {
    noteFailure(bindings, table, descriptor, error);
    built = failureResponse(error);
  }
  // Never a guarded answer: its body is chosen by the final check.
  if (prepare !== undefined && !guarded && built.late === undefined) built = await prepare(built);
  const showable = (): boolean => {
    if (!guarded) return true;
    try {
      return guard !== undefined && stamp !== undefined && guard.stillShowable(stamp) === true;
    } catch {
      return false;
    }
  };
  const spell = built.late;
  if (spell === undefined && !guarded && owner === undefined) return policy(built);
  // Spelled again after the handler's last await; every carrier calls it (`finalised`) last, synchronously.
  let cached: { readonly source: PublishedApiResponse; readonly answer: PublishedApiResponse } | undefined;
  let prepared: PublishedApiResponse | undefined;
  const last = (): PlainApiResponse | PublishedApiResponse => {
    const refusal = unavailable();
    if (refusal !== undefined) return policy(refusal);
    if (!showable()) return policy(withheld());
    if (spell === undefined) {
      prepared ??= publishResponse(policy(built));
      return prepared;
    }
    try {
      const next = spell();
      const stopped = unavailable();
      if (stopped !== undefined) return policy(stopped);
      if (!showable()) return policy(withheld());
      if (!isPublishedResponse(next)) return policy(next);
      if (cached?.source !== next) cached = { source: next, answer: publishResponse(policy(next)) };
      return cached.answer;
    } catch (error) {
      noteFailure(bindings, table, descriptor, error);
      return policy(showable() ? failureResponse(error) : withheld());
    }
  };
  return { ...last(), late: last };
}

/**
 * The kernel's dispatcher: lookup by specificity, Admission BEFORE every handler (also before the 404/405 answer),
 * then the plugin's serving state, then the handler under the final check. A member principal is served only from
 * the member table; nothing else ever reaches it.
 */
export class Dispatcher {
  private readonly routes: Router<MountedRoute>;
  private readonly publicRoutes: PublicRouter<MountedRoute>;
  private readonly apiRoutes: Router<MountedRoute>;
  private readonly ownDoors: ReadonlyMap<string, PublicRouter<MountedRoute>>;
  private readonly sockets: Router<MountedSocket>;
  private readonly members: Router<MountedMemberRoute>;
  private readonly streams = new Set<() => void>();

  constructor(
    private readonly bindings: DispatchBindings,
    tables: {
      readonly routes: readonly MountedRoute[];
      readonly sockets: readonly MountedSocket[];
      readonly memberRoutes: readonly MountedMemberRoute[];
    },
  ) {
    this.routes = new Router(orderRoutesBySpecificity(tables.routes));
    this.apiRoutes = new Router(this.routes.routes.filter(route => route.door === undefined));
    this.publicRoutes = new PublicRouter(
      this.routes.routes.filter(
        route => route.door === 'public' && (PUBLIC_DOOR_PLUGINS as readonly string[]).includes(route.owner.plugin),
      ),
    );
    this.ownDoors = new Map(
      PUBLIC_DOOR_PLUGINS.map(plugin => [
        plugin,
        new PublicRouter(this.publicRoutes.routes.filter(route => route.owner.plugin === plugin)),
      ]),
    );
    this.sockets = new Router(orderRoutesBySpecificity(tables.sockets));
    this.members = new Router(orderRoutesBySpecificity(tables.memberRoutes));
  }

  get table(): readonly MountedRoute[] {
    return this.routes.routes;
  }

  async dispatch(
    incoming: ApiRequest,
    delegation?: { readonly allowed: ReadonlySet<string>; readonly refused: (key: string) => void },
    /** The owner's yes to what this door refused a ferret (docs/bypass.md): what the door said would pass runs in place of its handler. */
    yes?: PersonWouldPass,
  ): Promise<ApiResponse> {
    const { work } = this.bindings;
    return work === undefined
      ? await this.serve(incoming, delegation, yes)
      : await timedRoute(work, incoming, request => this.serve(request, delegation, yes));
  }

  private async serve(
    incoming: ApiRequest,
    delegation?: { readonly allowed: ReadonlySet<string>; readonly refused: (key: string) => void },
    allowed?: PersonWouldPass,
  ): Promise<ApiResponse> {
    const { bypass } = this.bindings;
    const request = bypass === undefined ? this.stamped(incoming) : readAgain(this.stamped(incoming));
    const door = request.arrival.kind === 'door';
    if (!door && (request.principal?.kind === 'member' || request.principal?.kind === 'guest'))
      return await this.dispatchMember(request);
    const routes =
      request.arrival.kind === 'door'
        ? request.arrival.door === 'own'
          ? this.ownDoors.get(request.arrival.plugin)
          : this.publicRoutes
        : this.apiRoutes;
    const found = routes?.lookup(request.method, request.path) ?? { kind: 'not-found' as const };
    if (request.arrival.kind === 'delegated') {
      const key =
        found.kind === 'matched' ? `${found.route.method} ${found.route.path}` : `${request.method} [unrouted]`;
      if (found.kind !== 'matched' || delegation?.allowed.has(key) !== true) {
        try {
          delegation?.refused(key);
        } catch {
          /* The refusal stands if its log fails. */
        }
        return errorResponse(500, 'This plugin may not delegate that route.', 'delegate_refused');
      }
    }
    if (found.kind !== 'matched') {
      // Public and API tables do not reveal each other's paths or methods. Unknown public paths also bypass Gate.
      if (door) return withVersion(unknownRouteResponse(request.method, request.path), this.bindings.version);
      const decision = admit(
        this.bindings,
        'route',
        { ...UNROUTED, method: request.method, path: request.path },
        request,
        new Map(),
        null,
      );
      if (decision.outcome === 'refused') return withVersion(decision.response, this.bindings.version);
      return withVersion(
        found.kind === 'method-not-allowed'
          ? methodNotAllowedResponse(request.method, request.path, found.allowed)
          : unknownRouteResponse(request.method, request.path),
        this.bindings.version,
      );
    }
    request.onRoute?.(`${found.route.method} ${found.route.path}`);
    if (allowed !== undefined)
      return await this.matched(request, { route: letThrough(found.route, allowed), params: found.params }, door);
    let yes: PersonWouldPass | undefined;
    const response = await this.matched(request, found, door, given => {
      yes = given;
    });
    if (bypass === undefined || (response.status !== 403 && yes === undefined)) return response;
    const ferret = this.ferretOf(request);
    if (ferret === undefined) return response;
    try {
      return await bypass.offer(
        {
          request,
          key: `${found.route.method} ${found.route.path}`,
          owner: found.route.owner.title,
          ...(yes === undefined ? {} : { yes }),
        },
        ferret,
        response,
      );
    } catch {
      return response;
    }
  }

  /** Whose call this is when a ferret's own credential carries it: asked of admission as for a path anybody signed in may name. */
  private ferretOf(request: ApiRequest): ReturnType<typeof ferretOfStanding> {
    try {
      const decision = this.bindings.admission()?.admit({
        table: 'route',
        descriptor: { ...UNROUTED, method: request.method, path: request.path },
        request,
        params: new Map(),
      });
      return decision?.outcome === 'admitted' ? ferretOfStanding(decision.standing) : undefined;
    } catch {
      return undefined;
    }
  }

  /** One call to a route of the table: admission, the plugin's serving state, then the handler under the final check. */
  private async matched(
    request: ApiRequest,
    found: { readonly route: MountedRoute; readonly params: RouteParameters },
    door: boolean,
    wouldPass?: (yes: PersonWouldPass) => void,
  ): Promise<ApiResponse> {
    if (door && (notServing(found.route.owner) !== undefined || found.route.handle === undefined))
      return withVersion(unknownRouteResponse(request.method, request.path), this.bindings.version);
    const key = `${found.route.method} ${found.route.path}`;
    const { turnedBack } = this.bindings;
    const open = found.route.caller === 'person' && turnedBack !== undefined ? doorOf(key)?.open : undefined;
    const decision = admit(
      this.bindings,
      'route',
      found.route,
      request,
      found.params,
      undefined,
      open !== undefined && request.arrival.kind !== 'delegated',
    );
    if (decision.outcome === 'refused') return withVersion(decision.response, this.bindings.version);
    if (open !== undefined) {
      const ferret = ferretOfStanding(decision.standing);
      const back = ferret === undefined ? undefined : turnedBack?.(key, open, ferret, found.params);
      if (back !== undefined) return withVersion(back, this.bindings.version);
    }
    const refusal = notServing(found.route.owner);
    const handle = found.route.handle;
    if (refusal !== undefined || handle === undefined)
      return withVersion(
        door
          ? unknownRouteResponse(request.method, request.path)
          : (refusal ?? skeletonResponse(found.route.owner.title)),
        this.bindings.version,
      );
    const call = {
      request,
      params: found.params,
      ...decision.standing,
      ...(wouldPass === undefined ? {} : { wouldPass }),
    } as CallContext;
    let executed = false;
    // The receipt sits OUTSIDE the slice timing: a replay, a refusal or a waiter never reaches `effect`, so it runs no
    // handler and logs no slice; only the first call is timed as a route slice.
    const effect = (given: CallContext): Promise<ApiResponse> => {
      executed = true;
      return prologue(this.bindings, found.route, () => handle(given));
    };
    const response = await runInCall({ actor: decision.actor, standing: decision.standing, request }, () =>
      run(
        this.bindings,
        'route',
        found.route,
        () => this.once(found.route, call, decision.standing, effect),
        found.route.owner,
        // Decided once, after the handler (and any 304 it chose), before the final check publishes it: only an
        // opted-in route's plain 200 JSON GET.
        async built => {
          const packed = await compressed(
            request,
            built,
            this.bindings.compressor,
            found.route.compress === true,
          ).catch((): { readonly response: ApiResponse; readonly gzip?: Uint8Array } => ({ response: built }));
          return packed.gzip === undefined ? packed.response : { ...packed.response, gzip: packed.gzip };
        },
      ),
    );
    if (executed)
      this.recorded({
        table: 'route',
        descriptor: found.route,
        request,
        params: found.params,
        decision,
        status: response.status,
        response,
      });
    return response;
  }

  /**
   * The handler of one admitted call, under the route's receipt when the route is `idempotent` (CORE-6b): a call that
   * carries a request id runs at most once per (caller, route, id), and a repeat is answered from its receipt. `effect`
   * is the ONLY thing that runs the handler, so a replay or a refusal never counts as an executed (audited) call.
   */
  private async once(
    route: MountedRoute,
    call: CallContext,
    standing: object,
    effect: (call: CallContext) => Promise<ApiResponse>,
  ): Promise<ApiResponse> {
    const idempotent = route.idempotent;
    if (idempotent === undefined) return await effect(call);
    const receipts = this.bindings.receipts;
    if (receipts === undefined)
      return errorResponse(
        503,
        'this daemon cannot keep a receipt right now, so it makes no change',
        ONCE_CODES.unavailable,
      );
    return await receipts.serve(
      {
        request: call.request,
        route: `${route.method} ${route.path}`,
        caller: callerOf(standing, call.request),
        idempotent,
      },
      (request, once) => effect({ ...call, request, ...(once === undefined ? {} : { once }) }),
    );
  }

  /** Tells Gate about one audited call after its handler settled (`Admission.recorded`); never changes the answer. */
  private recorded(input: {
    readonly table: 'route' | 'socket' | 'member';
    readonly descriptor: (RouteDescriptor | MemberRouteDescriptor) & { readonly audit: RouteDescriptor['audit'] };
    readonly request: ApiRequest;
    readonly params: RouteParameters;
    readonly decision: { readonly standing: object; readonly actor: Actor };
    readonly status: number;
    readonly response?: ApiResponse;
  }): void {
    if (!('record' in input.descriptor.audit)) return;
    try {
      this.bindings.admission()?.recorded?.({
        table: input.table,
        descriptor: input.descriptor as ScopedRoute,
        request: input.request,
        params: input.params,
        standing: input.decision.standing,
        actor: input.decision.actor,
        ...(input.request.principal === undefined ? {} : { principal: input.request.principal }),
        status: input.status,
        ...(input.response === undefined ? {} : { response: input.response }),
      });
    } catch {
      // The record is Gate's; the answer stands.
    }
  }

  /** The call with the serving build named on it; a caller cannot supply one. */
  private stamped(request: ApiRequest): ApiRequest {
    return { ...request, build: this.bindings.build ?? this.bindings.version };
  }

  private async dispatchMember(incoming: ApiRequest): Promise<ApiResponse> {
    const request = this.stamped(incoming);
    const found = this.members.lookup(request.method, request.path);
    if (found.kind === 'matched') request.onRoute?.(`${found.route.method} ${found.route.path}`);
    const admission = this.bindings.admission();
    const wrongKind =
      found.kind === 'matched' && (request.principal?.kind === 'guest') !== (found.route.member === 'guest');
    if (found.kind !== 'matched' || admission === undefined || wrongKind) {
      const response =
        found.kind === 'matched' && !wrongKind
          ? ADMISSION_UNAVAILABLE()
          : errorResponse(403, 'A member session reaches only the shared catalog routes.', 'member_only');
      noteRefusal(this.bindings, 'member', found.kind === 'matched' ? found.route.path : undefined, request, response);
      return withVersion(response, this.bindings.version);
    }
    let decision: AdmissionDecision<object>;
    try {
      decision = admission.admitMember({ table: 'member', descriptor: found.route, request, params: found.params });
    } catch {
      decision = { outcome: 'refused', response: ADMISSION_UNAVAILABLE() };
    }
    if (decision.outcome === 'refused') {
      noteRefusal(this.bindings, 'member', found.route.path, request, decision.response);
      return withVersion(decision.response, this.bindings.version);
    }
    const refusal = notServing(found.route.owner);
    const handle = found.route.handle;
    if (refusal !== undefined || handle === undefined)
      return withVersion(refusal ?? skeletonResponse(found.route.owner.title), this.bindings.version);
    const call = { request, params: found.params, ...decision.standing } as MemberCallContext;
    let executed = false;
    const response = await runInCall({ actor: decision.actor }, () =>
      run(
        this.bindings,
        'member',
        found.route,
        () => {
          // A member route is never `idempotent` (MemberRouteDescriptor has no such field), so it needs no receipt.
          executed = true;
          return prologue(this.bindings, found.route, () => handle(call));
        },
        found.route.owner,
      ),
    );
    if (executed)
      this.recorded({
        table: 'member',
        descriptor: found.route,
        request,
        params: found.params,
        decision,
        status: response.status,
        response,
      });
    return response;
  }

  /**
   * Which declared socket would take this request: its owner and its template, as declared. Asks nothing of admission
   * and runs nothing, so a listener that serves one plugin's route can check the table claims it for that plugin.
   */
  socketClaim(
    request: Pick<ApiRequest, 'method' | 'path'>,
  ): { readonly plugin: PluginId; readonly method: string; readonly path: string } | undefined {
    const found = this.sockets.lookup(request.method, request.path);
    if (found.kind !== 'matched') return undefined;
    return { plugin: found.route.owner.plugin, method: found.route.method, path: found.route.path };
  }

  /** The socket upgrade: the same admission, asked before `accept`. `unclaimed` lets the caller serve plain HTTP. */
  async upgrade(request: ApiRequest): Promise<SocketUpgradeDecision> {
    if (request.arrival.kind === 'door') return { outcome: 'unclaimed' };
    const found = this.sockets.lookup(request.method, request.path);
    if (found.kind !== 'matched') return { outcome: 'unclaimed' };
    const decision = admit(this.bindings, 'socket', found.route, request, found.params);
    if (decision.outcome === 'refused') return { outcome: 'refused', response: decision.response };
    const refusal = notServing(found.route.owner);
    const accept = found.route.accept;
    if (refusal !== undefined || accept === undefined)
      return { outcome: 'refused', response: refusal ?? skeletonResponse(found.route.owner.title) };
    const call = { request, params: found.params, ...decision.standing } as CallContext;
    try {
      const attach = await runInCall({ actor: decision.actor, standing: decision.standing }, () => accept(call));
      this.recorded({ table: 'socket', descriptor: found.route, request, params: found.params, decision, status: 101 });
      return {
        outcome: 'accepted',
        attach: async downstream => {
          let closed = false;
          let handler: import('../contract/socket.ts').SocketHandler | undefined;
          const end = (): void => {
            if (closed) return;
            closed = true;
            this.streams.delete(recheck);
            downstream.close(SOCKET_CLOSES.unauthorized.code, SOCKET_CLOSES.unauthorized.reason);
            handler?.close(SOCKET_CLOSES.unauthorized);
          };
          const allowed = (): boolean => !closed && this.reauthorize(request);
          const recheck = (): void => {
            if (!allowed()) end();
          };
          this.streams.add(recheck);
          recheck();
          if (closed) throw new Error('this stream is no longer admitted');
          try {
            handler = await attach({
              send: (frame, permit, onDenied) => {
                if (!allowed()) {
                  end();
                  return undefined;
                }
                return downstream.send(
                  frame,
                  () => allowed() && (permit === undefined || permit() === true),
                  // A frame's own denial drops that frame; a caller that lost standing still ends the whole stream.
                  onDenied === undefined
                    ? undefined
                    : () => {
                        if (allowed()) onDenied();
                        else end();
                      },
                );
              },
              close: (code, reason) => {
                closed = true;
                this.streams.delete(recheck);
                downstream.close(code, reason);
              },
              bufferedBytes: () => downstream.bufferedBytes(),
              ...(downstream.drained === undefined ? {} : { drained: downstream.drained.bind(downstream) }),
            });
            if (closed) {
              handler.close(SOCKET_CLOSES.unauthorized);
              throw new Error('this stream is no longer admitted');
            }
            if (!allowed()) {
              end();
              throw new Error('this stream is no longer admitted');
            }
            const attached = handler;
            return {
              open: async () => {
                recheck();
                if (!closed) await attached.open();
              },
              fromClient: frame => {
                recheck();
                if (!closed) attached.fromClient(frame);
              },
              close: ended => {
                closed = true;
                this.streams.delete(recheck);
                attached.close(ended);
              },
            };
          } catch (error) {
            this.streams.delete(recheck);
            end();
            throw error;
          }
        },
      };
    } catch (error) {
      noteFailure(this.bindings, 'socket', found.route, error);
      const response = failureResponse(error);
      this.recorded({
        table: 'socket',
        descriptor: found.route,
        request,
        params: found.params,
        decision,
        status: response.status,
        response,
      });
      return { outcome: 'refused', response };
    }
  }

  /** A live serving-state transition re-admits every attached stream immediately (§7.1). */
  reauthorizeStreams(): void {
    for (const recheck of [...this.streams]) recheck();
  }

  /** The session layer's question about a stream already open: the same socket route, asked again (R217). */
  reauthorize(request: ApiRequest): boolean {
    const found = this.sockets.lookup(request.method, request.path);
    return (
      found.kind === 'matched' && notServing(found.route.owner) === undefined && this.readmit(request, found.route)
    );
  }

  /** Re-admits an open stream after a provider's generation moved (§7.1); false closes it `4401`. */
  readmit(request: ApiRequest, descriptor: ScopedRoute): boolean {
    try {
      return this.bindings.admission()?.readmit(request, descriptor) === true;
    } catch {
      return false;
    }
  }
}

export { admit as admitCall, run as runGuarded };
