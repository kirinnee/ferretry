import type { RouteHandler } from '@ferretry/kernel/contract';
import { WorkUnitsReportSchema } from '../../contract/work-units.ts';
import { answer } from './http.ts';

/**
 * `GET /v1/board/work/units`: the work units of the board as it stands now. A read: it writes nothing. The answer is parsed with
 * the wire schema on its way out, so a read that drifts from it is an error here, never a shape a reader meets.
 */
export function workUnitsRoutes(units: { read(): Promise<unknown> }): {
  readonly 'GET /v1/board/work/units': RouteHandler;
} {
  return {
    'GET /v1/board/work/units': async () => await answer(async () => WorkUnitsReportSchema.parse(await units.read())),
  };
}
