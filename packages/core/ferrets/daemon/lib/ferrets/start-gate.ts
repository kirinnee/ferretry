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
}

/** What a start with a request id answered: the ferret, and whether this id had already been given it. */
interface GatedStart {
  readonly ferret: FerretId;
  readonly replayed: boolean;
}

export interface StartGate {
  /** `LifecycleApi.reserve`: the id this request id WILL start, kept before anything is spawned. */
  reserve(requestId: string, digest: string): Promise<Result<FerretId, ReserveFailure>>;
  /** A start under a request id: reserved, one at a time per id, and a replay adopts what the first run left. */
  start(
    request: StartRequest,
    origin: LaunchOrigin,
    call: { readonly requestId: string; readonly digest?: string },
    admission?: StartAdmission,
  ): Promise<Result<GatedStart, ReserveFailure>>;
}

const UNSURE =
  'this request id started a ferret whose terminal could not be checked, so nothing was started again: try again in a moment';

/**
 * The digest of a start request made in-process: its canonical JSON without the request-only `allowScratch` override
 * (which decides whether a start is let through, never WHICH start it is). The HTTP route digests the bytes it received.
 */
function startDigest(request: StartRequest): string {
  const { options, ...rest } = request;
  const { allowScratch: _override, ...kept } = options ?? {};
  return requestDigest({ ...rest, ...(options === undefined ? {} : { options: kept }) });
}

/**
 * EVERY START THAT CARRIES A REQUEST ID goes through here, the HTTP route and an in-process caller (a loop) alike:
 *
 *  1. one at a time per request id: a retry racing its original waits and then finds what the original left;
 *  2. the id's ferret is RESERVED before anything is spawned (durable; same id and digest → the same ferret, another
 *     digest → `digest-mismatch`);
 *  3. a replay ADOPTS what the first run left: a ferret that already started is answered as it is; one recorded `starting`
 *     with no handle is looked for in the runner BY ITS PRE-MINTED ID: a live pane found → `attach`, proved not there →
 *     start again under the same id, and if the runner cannot tell, nothing is spawned (never a blind second spawn).
 */
export function createStartGate(deps: StartGateDeps): StartGate {
  const inFlight = new Map<string, Promise<unknown>>();
  const oneAtATime = async <T>(requestId: string, work: () => Promise<T>): Promise<T> => {
    const before = inFlight.get(requestId) ?? Promise.resolve();
    const run = before.then(work, work);
    const settled = run.catch(() => undefined);
    inFlight.set(requestId, settled);
    try {
      return await run;
    } finally {
      if (inFlight.get(requestId) === settled) inFlight.delete(requestId);
    }
  };
  const fresh = (): FerretId => deps.newId();

  return {
    reserve: async (requestId, digest) => await deps.reservations.reserve(requestId, digest, fresh),
    start: async (request, origin, call, admission = {}) =>
      await oneAtATime(call.requestId, async (): Promise<Result<GatedStart, ReserveFailure>> => {
        const held = await deps.reservations.peek(call.requestId);
        if (!held.ok) return held;
        let digest = call.digest ?? held.value?.digest;
        if (digest === undefined) {
          try {
            digest = startDigest(request);
          } catch {
            return err({
              code: 'refused',
              reason: 'this start request cannot be digested, so it cannot be made idempotent',
            });
          }
        }
        const reserved = await deps.reservations.reserve(call.requestId, digest, fresh);
        if (!reserved.ok) return reserved;
        const ferret = reserved.value;
        const record = deps.record(ferret);
        const spawn = async (replayed: boolean) => {
          const started = await deps.service.start(request, origin, { ...admission, ferret });
          return started.ok ? ok({ ferret: started.value, replayed }) : started;
        };
        if (record === undefined) return await spawn(false);
        // Already past its launch (working, stopped, failed), or its handle is kept: this id has its ferret.
        if (record.state !== 'starting' || record.handle !== undefined) return ok({ ferret, replayed: true });
        // Recorded `starting`, no handle: the first run died between the pane and the handle. Ask the runner by name.
        const runner = deps.runnerOf(ferret);
        const pane = runner?.paneOf === undefined ? 'gone' : await runner.paneOf(ferret);
        if (pane === undefined) return err({ code: 'failed', reason: UNSURE });
        if (pane === 'gone') return await spawn(true);
        const adopted = await deps.service.attach(ferret, pane, origin);
        return adopted.ok ? ok({ ferret, replayed: true }) : adopted;
      }),
  };
}
