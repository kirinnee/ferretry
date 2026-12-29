import { isFerretCall, ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, decodeParameter, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import type { Log, Redaction } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import {
  PacksEndpoints,
  type FerretPackPatchResult,
  type FerretPackSwitch,
  type PackEvents,
  type PackMessages,
  type PackTable,
  type PackCleanUpJobResult,
  type PackCleanUpRequest,
  type PackCleanUpStart,
  type PackInventory,
  type PackRecommendation,
  type PackRoutingAcceptRequest,
  type PackRoutingWriteResult,
  type PackView,
  type RoutingUndo,
  type PackCleanUpStatus,
} from '../../contract/index.ts';
import { eventLimit } from './pack-events.ts';
import { messagesLimit } from './pack-messages.ts';

/**
 * PACK MODE'S ROUTES (docs/pack-mode.md): the settings page's view, a recommendation, a
 * lead's pack table and one ferret's own switch. Today's `pack` mount, handler for handler, less the helper start:
 * `fy new` is Ferrets' verb now, so Packs answers no start route.
 *
 * CLEAN UP, the routing prompt's generator: the inventory is a `fleet.use` read; starting a clean-up ferret, accepting
 * and undoing are a PERSON's acts — a ferret's own credential is refused, so no agent spends a model run or rewrites the
 * prompt unasked.
 */
export interface PackSubsystem {
  readonly service: {
    view(): Promise<Omit<PackView, 'undo' | 'cleanUp'>>;
    recommend(input: { readonly task?: string | undefined }): Promise<PackRecommendation>;
    inventory(): Promise<PackInventory>;
  };
  readonly routing: {
    readonly cleanUp: {
      status(): Promise<PackCleanUpStatus>;
      start(request: PackCleanUpRequest): Promise<PackCleanUpStart>;
      job(id: string): Promise<PackCleanUpJobResult | undefined>;
    };
    readonly file: {
      undoable(): Promise<RoutingUndo | undefined>;
      accept(request: PackRoutingAcceptRequest): Promise<PackRoutingWriteResult>;
      undo(): Promise<PackRoutingWriteResult>;
    };
  };
  /** `caller` is the asking ferret, derived from its credential; absent for a person. */
  table(ferret: string, caller?: string): Promise<PackTable | undefined>;
  /** The pack's state-changes log, newest first, cut to `limit`; `undefined` when there is no such ferret. */
  events(ferret: string, caller: string | undefined, limit: number): Promise<PackEvents | undefined>;
  /** Who wrote to whom in the pack, newest first, cut to `limit`; `undefined` when there is no such ferret. */
  messages(
    ferret: string,
    caller: string | undefined,
    options: { readonly limit: number; readonly includeFerretry: boolean },
  ): Promise<PackMessages | undefined>;
  /** `undefined` when there is no such ferret. */
  /** How one ferret's own switch stands; `undefined` where there is no such ferret. */
  readSwitch(ferret: string): Promise<FerretPackSwitch | undefined>;
  setSwitch(ferret: string, enabled: boolean): Promise<FerretPackPatchResult | undefined>;
}

type Call = Parameters<RouteHandler>[0];

/** Refuses a ferret's own credential: only a person (at the machine, or a paired device) does these. */
function personOnly(call: Call, act: string): void {
  if (isFerretCall(call)) throw new ApiError(403, `only a person can ${act}; ask the owner`, 'forbidden');
}

/**
 * What a person or a ferret is told when a read FAILED for a reason no handler named (a provider that threw, a document
 * that did not parse). The cause goes to the daemon log, whole; the answer says what could not be read and where the
 * cause is, and quotes none of it (a cause can carry anything a provider said).
 */
const UNREADABLE =
  'Pack mode could not read what it needs from this machine just now. The cause is in the daemon log; try again in a moment.';

/** Every answer is decided on live facts or a live ferret. */
export function packRoutes(subsystem: PackSubsystem, redaction: Redaction, log: Log) {
  const restate = (error: unknown, route: string): unknown => {
    if (error instanceof ApiError) return error;
    log.error(`${route} failed: ${error instanceof Error ? error.message : String(error)}`, { route });
    return new ApiError(503, UNREADABLE, 'pack_unavailable');
  };
  // This read deliberately answers 404 for an unusable id and serializes inside Redaction.read.
  const { job, ...table } = PacksEndpoints;
  const routes = serveEndpoints(
    table,
    {
      view: async () => {
        const [base, undo, cleanUp] = await Promise.all([
          subsystem.service.view(),
          subsystem.routing.file.undoable(),
          subsystem.routing.cleanUp.status(),
        ]);
        return { ...base, ...(undo === undefined ? {} : { undo }), cleanUp };
      },
      inventory: async () => await subsystem.service.inventory(),
      cleanUp: async ({ call, body }) => {
        personOnly(call, 'start a routing prompt clean-up');
        const started = await subsystem.routing.cleanUp.start(body);
        return rawAnswer(
          jsonResponse(PacksEndpoints.cleanUp.response.parse(started), started.outcome === 'started' ? 201 : 200),
        );
      },
      accept: async ({ call, body }) => {
        personOnly(call, 'accept a cleaned-up routing prompt');
        return await subsystem.routing.file.accept(body);
      },
      undo: async ({ call }) => {
        personOnly(call, 'undo an accepted routing prompt');
        return await subsystem.routing.file.undo();
      },
      recommend: async ({ body }) => await subsystem.service.recommend(body),
      table: async ({ call, params: { ferretId } }) => {
        // Mask excerpts WHOLE before cutting, so a secret straddling the cut remains hidden.
        const found = await subsystem.table(ferretId, ferretOf(call));
        if (found === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
        return found;
      },
      events: async ({ call, params: { ferretId } }) => {
        const found = await subsystem.events(
          ferretId,
          ferretOf(call),
          eventLimit(call.request.query.get('limit')?.[0]),
        );
        if (found === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
        return found;
      },
      messages: async ({ call, params: { ferretId } }) => {
        const found = await subsystem.messages(ferretId, ferretOf(call), {
          limit: messagesLimit(call.request.query.get('limit')?.[0]),
          includeFerretry: call.request.query.get('ferretry')?.[0] === '1',
        });
        if (found === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
        return found;
      },
      readSwitch: async ({ params: { ferretId } }) => {
        const found = await subsystem.readSwitch(ferretId);
        if (found === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
        return found;
      },
      setSwitch: async ({ params: { ferretId }, body }) => {
        const done = await subsystem.setSwitch(ferretId, body.enabled);
        if (done === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
        return done;
      },
    },
    restate,
  );
  return {
    ...routes,
    [job.key]: async (call: Call) => {
      try {
        const id = decodeParameter(call.params.get('jobId') ?? '');
        const found =
          id === undefined || id === '' ? undefined : await subsystem.routing.cleanUp.job(id).catch(() => undefined);
        if (found === undefined) throw new ApiError(404, 'no such routing prompt clean-up', 'not-found');
        const { suggestion } = found;
        if (suggestion === undefined) return jsonResponse(PacksEndpoints.job.response.parse(found));
        // Mask again while serializing: the vault may have learned a secret since the rewrite was kept.
        return await redaction.read(scope =>
          jsonResponse(
            PacksEndpoints.job.response.parse({
              ...found,
              suggestion: { ...suggestion, before: scope.text(suggestion.before), after: scope.text(suggestion.after) },
            }),
          ),
        );
      } catch (error) {
        throw restate(error, job.key);
      }
    },
  };
}
