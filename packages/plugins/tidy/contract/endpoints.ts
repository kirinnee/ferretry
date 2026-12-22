import { endpoint, endpoints } from '@ferretry/kernel/contract';
import {
  ScratchPlanListSchema,
  ScratchSweepRequestSchema,
  ScratchSweepViewSchema,
  TidyClosedSchema,
  TidyCloseRequestSchema,
  TidyPlanRequestSchema,
  TidyPlanSchema,
} from './wire.ts';
import { TidyWorktreeRemoveRequestSchema, TidyWorktreeRemoveResultSchema, TidyWorktreesSchema } from './worktrees.ts';

/** A sweep, a plan and a close each carry a few ids and one short note, so 4 KiB is far above any valid body. */
const SMALL_BODY_BYTES = 4 * 1024;
/** Today's bound for up to 500 reviewed rows; a body the bound cuts off is refused as too large, never half read. */
const WORKTREE_BODY_BYTES = 64 * 1024;

/**
 * Tidy's ferret and scratch routes, once: the daemon half serves these rows, and `fy` and the Settings tab call them.
 * `GET /v1/gc` also reads one query parameter, `limit`; a row holds no query, so the daemon says which it takes.
 */
export const TidyEndpoints = endpoints({
  /** What a sweep would clear, for the first `limit` ferrets. */
  scratchPlan: endpoint('GET /v1/gc', { response: ScratchPlanListSchema }),
  sweep: endpoint('POST /v1/gc', {
    request: ScratchSweepRequestSchema,
    maxBytes: SMALL_BODY_BYTES,
    response: ScratchSweepViewSchema,
  }),
  /** One ferret's tidy plan; the body names the ferret only when the owner asks about another. Always send a body. */
  plan: endpoint('POST /v1/tidy/plan', {
    request: TidyPlanRequestSchema,
    maxBytes: SMALL_BODY_BYTES,
    response: TidyPlanSchema,
  }),
  close: endpoint('POST /v1/tidy/close', {
    request: TidyCloseRequestSchema,
    maxBytes: SMALL_BODY_BYTES,
    response: TidyClosedSchema,
  }),
});

const names = { project: 'project id' };

/**
 * A project's worktrees and their removal. Projects calls these two writes by their keys, so a body must keep the shape
 * `TidyWorktreeRemoveRequestSchema` names: exactly the rows a person reviewed. Both writes take the same body.
 */
export const TidyWorktreeEndpoints = endpoints({
  list: endpoint('GET /v1/tidy/worktrees/:project', { response: TidyWorktreesSchema, names }),
  remove: endpoint('POST /v1/tidy/worktrees/:project/remove', {
    request: TidyWorktreeRemoveRequestSchema,
    maxBytes: WORKTREE_BODY_BYTES,
    response: TidyWorktreeRemoveResultSchema,
    names,
  }),
  cleanMerged: endpoint('POST /v1/tidy/worktrees/:project/clean-merged', {
    request: TidyWorktreeRemoveRequestSchema,
    maxBytes: WORKTREE_BODY_BYTES,
    response: TidyWorktreeRemoveResultSchema,
    names,
  }),
});
