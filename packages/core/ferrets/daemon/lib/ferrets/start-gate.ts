import { requestDigest } from '@ferretry/kernel/worker-db';
import { type Result, err, ok } from '@ferretry/std';
import type {
  FerretId,
  FerretRecord,
  LaunchOrigin,
  Runner,
  StartFailure,
  StartRequest,
} from '../../../contract/index.ts';
import type { ReservationStore, ReserveFailure } from './reservations.ts';
import type { StartAdmission } from './start-admission.ts';

/** What the gate needs from the lifecycle service (a narrow view, so a test can stand one in). */
interface GateService {
  start(
    request: StartRequest,
    origin: LaunchOrigin,
    admission: StartAdmission,
  ): Promise<Result<FerretId, StartFailure>>;
  attach(ferret: FerretId, handle: string, origin: LaunchOrigin): Promise<Result<FerretId, StartFailure>>;
}

export interface StartGateDeps {
  readonly reservations: ReservationStore;
  readonly service: GateService;
  /** A fresh, server-minted ferret id. */
  readonly newId: () => FerretId;
  /** The held record of a ferret (`undefined`: none). */
  readonly record: (ferret: FerretId) => FerretRecord | undefined;
  /** The runner a ferret is on, from its record. */
  readonly runnerOf: (ferret: FerretId) => Runner | undefined;
  /** Whether the ferret waits in the start line: its request id has its ferret, and a replay must never launch it past the line. */
  readonly queued?: (ferret: FerretId) => boolean;
}

/** What a start with a request id answered: the ferret, and whether this id had already been given it. */
interface GatedStart {
  readonly ferret: FerretId;
  readonly replayed: boolean;
}

/** What a request id holds, read-only: its ferret, and whether that ferret was never recorded (`reserved`), is recorded and not stopped (`launched`), ran and is stopped or removed (`gone`), or ended `start_failed` with no handle (`failed`: its launch never ran). */
interface HeldStart {
  readonly requestId: string;
  readonly ferret: FerretId;
  readonly state: 'reserved' | 'launched' | 'gone' | 'failed';
}

export interface StartGate {
  /** `ReservationsApi.reservationOf`: what this principal's request id holds; `undefined` when nothing. Rejects when the store cannot be read. */
  reservationOf(principal: string, requestId: string): Promise<HeldStart | undefined>;
  /** `ReservationsApi.reservationsWith`: every request id of this principal that starts with `prefix`. Rejects when the store cannot be read. */
  reservationsWith(principal: string, prefix: string): Promise<readonly HeldStart[]>;
  /** `LifecycleApi.reserve`: the id this principal's request id WILL start, kept before anything is spawned. */
  reserve(principal: string, requestId: string, digest: string): Promise<Result<FerretId, ReserveFailure>>;
  /** A start under a request id: reserved, one at a time per (principal, id), and a replay adopts what the first run left. */
  start(
    request: StartRequest,
    origin: LaunchOrigin,
    call: StartGateCall,
    admission?: StartAdmission,
  ): Promise<Result<GatedStart, ReserveFailure>>;
}

/**
 * `principal`: who asked, as the DAEMON decided it (`http:<device | ferret | admin>`, `plugin:<consumer>`), never a request value:
 * a request id is a namespace per principal, so no other caller can take over or squat it. `digest`: only what the caller's own
 * reservation or recovery read holds the request id under; it never decides which start this is (the daemon digests that itself).
 */
interface StartGateCall {
  readonly principal: string;
  readonly requestId: string;
  readonly digest?: string;
}

const UNSURE =
  'this request id started a ferret whose terminal could not be checked, so nothing was started: try again in a moment';
const GONE =
  'this request id already started a ferret that is gone, so nothing was started again: use a new request id to start another';
const NEVER_RAN =
  'this request id started a ferret whose launch was cut short and never ran, so nothing was started again: use a new request id to start another';

/**
 * The digest of THE start a request id names, computed here from the final request (parent and `by` included) and who it is
 * for (the origin, which decides its birth), without the request-only `allowScratch` override (it decides whether a start is let
 * through, never WHICH start it is). A caller's digest is never adopted in its place.
 */
function startDigest(request: StartRequest, origin: LaunchOrigin): string {
  const { options, ...rest } = request;
  // `bypass` too: the same id sent again with a reason is the same start (the first, refused, left nothing behind).
  const { allowScratch: _override, bypass: _reason, modelCheck: _kept, ...kept } = options ?? {};
  return requestDigest({ request: { ...rest, ...(options === undefined ? {} : { options: kept }) }, origin });
}

/**
 * EVERY START THAT CARRIES A REQUEST ID goes through here, the HTTP route and an in-process caller (a loop) alike:
 *
 *  1. one at a time per (principal, request id): a retry racing its original waits and then finds what the original left;
 *  2. the id's ferret is RESERVED before anything is spawned (durable; same id → the same ferret), and bound to the digest the
 *     daemon computes over the final request AND its origin: another start under the same id is `digest-mismatch`, so a replay
 *     never changes who a ferret was started for;
 *  3. a replay ADOPTS what the first run left: a ferret that already started is answered as it is (one removed since is
 *     refused, not started again); one recorded `starting` with no handle that THIS process is launching is answered as in flight;
 *     one a previous process left is looked for in the runner BY ITS PRE-MINTED ID: a live pane found → `attach`, proved not
 *     there → start again under the same id, and if the runner cannot tell, nothing is spawned (never a blind second spawn).
 */
export function createStartGate(deps: StartGateDeps): StartGate {
  const inFlight = new Map<string, Promise<unknown>>();
  const oneAtATime = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = inFlight.get(key) ?? Promise.resolve();
    const run = before.then(work, work);
    const settled = run.catch(() => undefined);
    inFlight.set(key, settled);
    try {
      return await run;
    } finally {
      if (inFlight.get(key) === settled) inFlight.delete(key);
    }
  };
  /** The ferrets THIS process has begun spawning: a `starting` record with no handle among them is a launch under way, not a dead one's. */
  const launchedHere = new Set<FerretId>();
  const fresh = (): FerretId => deps.newId();

  const stateOf = (ferret: FerretId, spawned: boolean): HeldStart['state'] => {
    const record = deps.record(ferret);
    if (record === undefined) return spawned ? 'gone' : 'reserved';
    if (record.state !== 'stopped') return 'launched';
    return record.cause?.kind === 'start_failed' && record.handle === undefined ? 'failed' : 'gone';
  };

  return {
    reservationOf: async (principal, requestId) => {
      const held = await deps.reservations.peek(principal, requestId);
      if (!held.ok) throw new Error(held.error.reason);
      return held.value === undefined
        ? undefined
        : { requestId, ferret: held.value.ferret, state: stateOf(held.value.ferret, held.value.spawned) };
    },
    reservationsWith: async (principal, prefix) => {
      const held = await deps.reservations.list(principal, prefix);
      if (!held.ok) throw new Error(held.error.reason);
      return held.value.map(row => ({
        requestId: row.requestId,
        ferret: row.ferret,
        state: stateOf(row.ferret, row.spawned),
      }));
    },
    reserve: async (principal, requestId, digest) =>
      await deps.reservations.reserve(principal, requestId, digest, fresh),
    start: async (request, origin, call, admission = {}) =>
      await oneAtATime(
        `${call.principal}\u0000${call.requestId}`,
        async (): Promise<Result<GatedStart, ReserveFailure>> => {
          const { principal, requestId } = call;
          let computed: string;
          try {
            computed = startDigest(request, origin);
          } catch {
            return err({
              code: 'refused',
              reason: 'this start request cannot be digested, so it cannot be made idempotent',
            });
          }
          const held = await deps.reservations.peek(principal, requestId);
          if (!held.ok) return held;
          if (held.value !== undefined && call.digest !== undefined && held.value.digest !== call.digest)
            return err({ code: 'digest-mismatch' });
          const reserved =
            held.value !== undefined
              ? ok(held.value.ferret)
              : await deps.reservations.reserve(principal, requestId, call.digest ?? computed, fresh);
          if (!reserved.ok) return reserved;
          const bound = await deps.reservations.bind(principal, requestId, computed);
          if (!bound.ok) return bound;
          const ferret = reserved.value;
          const spawned = held.value?.spawned === true;
          const spawn = async (replayed: boolean) => {
            launchedHere.add(ferret);
            const started = await deps.service.start(request, origin, { ...admission, ferret });
            if (deps.record(ferret) === undefined) launchedHere.delete(ferret);
            else await deps.reservations.markSpawned(principal, requestId);
            return started.ok ? ok({ ferret: started.value, replayed }) : started;
          };
          const record = deps.record(ferret);
          if (record === undefined) return spawned ? err({ code: 'refused', reason: GONE }) : await spawn(false);
          if (!spawned) await deps.reservations.markSpawned(principal, requestId);
          // A ferret on a linked machine never has a handle here, and its launch is that machine's to tell.
          const unlaunched = record.state === 'starting' && record.handle === undefined && record.machine === undefined;
          if (!unlaunched) launchedHere.delete(ferret);
          // Ended `start_failed` with no handle: its launch never ran. A replay says so, never "started".
          if (record.state === 'stopped' && record.cause?.kind === 'start_failed' && record.handle === undefined)
            // On a linked machine it may still run there, so only a start of this machine is said to be over.
            return err({ code: 'failed', reason: NEVER_RAN, ...(record.machine === undefined ? { over: true } : {}) });
          // Past its launch (working, stopped), or its handle is kept: this id has its ferret.
          if (!unlaunched) return ok({ ferret, replayed: true });
          // Waiting for the machine: it has its ferret and its place in line, and only the line starts it.
          if (deps.queued?.(ferret) === true) return ok({ ferret, replayed: true });
          // This process is launching it right now (a detached start answers once recorded): never probe, never spawn again.
          if (launchedHere.has(ferret)) return ok({ ferret, replayed: true });
          // A previous process left it `starting` with no handle: it died between the pane and the handle. Ask the runner by name.
          const runner = deps.runnerOf(ferret);
          const pane = runner?.paneOf === undefined ? 'gone' : await runner.paneOf(ferret);
          if (pane === undefined) return err({ code: 'failed', reason: UNSURE });
          if (pane === 'gone') return await spawn(true);
          const adopted = await deps.service.attach(ferret, pane, origin);
          return adopted.ok ? ok({ ferret, replayed: true }) : adopted;
        },
      ),
  };
}
