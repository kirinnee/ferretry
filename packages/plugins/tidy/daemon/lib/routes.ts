/** Tidy's route handlers: parse, ask the service, answer. Copied from today's `scratch-gc.ts` and `tidy.ts` mounts. */
import { ApiError, type ApiRequest, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { ferretOf } from '@ferretry/core-gate/contract';
import { SCRATCH_CODES, TIDY_CODES, TidyEndpoints, type TidyPlanRequest } from '../../contract/index.ts';
import type { ScratchCollector } from './scratch-collector.ts';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import type { TidyCloseResult, TidyPlanResult } from './service.ts';

const DEFAULT_LIMIT = 20;

function requestedLimit(request: ApiRequest): number {
  for (const [name] of request.query) {
    if (name !== 'limit') throw new ApiError(400, `unknown gc parameter ${name}`, SCRATCH_CODES.unknownParameter);
  }
  const raw = request.query.get('limit')?.[0];
  if (raw === undefined) return DEFAULT_LIMIT;
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new ApiError(400, 'gc limit must be a positive whole number', SCRATCH_CODES.invalidLimit);
  return limit;
}

/** What a plan route needs from the service. */
export interface TidyPlanner {
  plan(ferret: NonNullable<ReturnType<typeof ferretOf>>): Promise<TidyPlanResult>;
  /** Whether the ferret is one this machine knows. */
  known(ferret: NonNullable<ReturnType<typeof ferretOf>>): Promise<boolean>;
  close(
    ferret: NonNullable<ReturnType<typeof ferretOf>>,
    id: AskId,
    note: string | undefined,
    by: string,
  ): Promise<TidyCloseResult>;
}

/** Who closes: the calling ferret from its credential, else the caller's own owner actor (`host`, or `device:<id>`). `body.ferret` only scopes WHICH ferret's asks may be closed, never who closes. */
const closerOf = (call: CallContext, ferret: string): string =>
  ferretOf(call) !== undefined
    ? ferret
    : call.credential?.tokenClass === 'device'
      ? `device:${String(call.credential.principal.holder)}`
      : 'host';

/**
 * The plan is a read of ONE ferret's work. A ferret's own credential decides whose: itself, and naming any other ferret is
 * refused, so a ferret cannot ask for another's plan. A caller that is not a ferret (the owner at the machine, a paired
 * device) has no work of its own, so it must name the ferret to tidy (v4's `--session`) and is refused with how to when it
 * does not.
 */
export function tidyRoutes(collector: ScratchCollector, planner: TidyPlanner) {
  /** The ferret a tidy call is for: the caller's own, or (owner only) the one it names; the same rule for plan and close. */
  const targetOf = async (call: CallContext, requested: TidyPlanRequest) => {
    const own = ferretOf(call);
    if (own !== undefined && requested.ferret !== undefined && requested.ferret !== own)
      throw new ApiError(
        403,
        'fy tidy: a ferret tidies only its own work; the owner names another ferret with --ferret <id>',
        TIDY_CODES.notYours,
      );
    const ferret = own ?? requested.ferret;
    if (ferret === undefined)
      throw new ApiError(
        403,
        'fy tidy tidies the work of one ferret: run it inside that ferret’s own pane, or name it with --ferret <id>',
        TIDY_CODES.forbidden,
      );
    if (own === undefined && !(await planner.known(ferret)))
      throw new ApiError(404, `no ferret ${ferret} on this machine`, TIDY_CODES.unknownFerret);
    return ferret;
  };
  return serveEndpoints(TidyEndpoints, {
    scratchPlan: async ({ call }) => [...(await collector.plan(requestedLimit(call.request)))],
    sweep: async ({ body }) => await collector.sweep(body.force),
    close: async ({ call, body }) => {
      const ferret = await targetOf(call, body);
      const result = await planner.close(ferret, body.id, body.note, closerOf(call, ferret));
      if (!result.ok)
        throw new ApiError(
          result.reason === 'not-closeable' ? 409 : 503,
          result.reason === 'not-closeable'
            ? `fy tidy: ${result.message}`
            : `the ask could not be closed: ${result.message}`,
          result.reason === 'not-closeable' ? TIDY_CODES.notCloseable : TIDY_CODES.unavailable,
        );
      return { id: body.id };
    },
    plan: async ({ call, body }) => {
      const ferret = await targetOf(call, body);
      const result = await planner.plan(ferret);
      if (!result.ok)
        throw new ApiError(503, `the tidy plan could not be read: ${result.message}`, TIDY_CODES.unavailable);
      return result.plan;
    },
  });
}
