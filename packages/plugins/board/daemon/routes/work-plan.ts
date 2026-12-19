import type { RouteHandler } from '@ferretry/kernel/contract';
import { WorkPlanReportSchema } from '../../contract/index.ts';
import { answer } from './http.ts';

/**
 * `GET /v1/board/work/plan`: what the scheduler would do with the board as it stands now. A read: it writes nothing (the
 * planning tick is the one thing that writes), so looking at the plan never changes it.
 */
export function workPlanRoutes(plan: { preview(): Promise<unknown> }): {
  readonly 'GET /v1/board/work/plan': RouteHandler;
} {
  // The answer is parsed with the wire schema on its way out, so a plan that drifts from it is an error here, never a shape a reader meets.
  return {
    'GET /v1/board/work/plan': async () => await answer(async () => WorkPlanReportSchema.parse(await plan.preview())),
  };
}
