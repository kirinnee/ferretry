import type { RouteHandler } from '@ferretry/kernel/contract';
import { WorkTrainsReportSchema } from '../../contract/work-trains.ts';
import { answer } from './http.ts';

/**
 * `GET /v1/board/work/trains`: the merge trains of the board as it stands now. A read: it writes nothing. The answer is parsed with
 * the wire schema on its way out, so a read that drifts from it is an error here, never a shape a reader meets.
 */
export function workTrainsRoutes(trains: { read(): Promise<unknown> }): {
  readonly 'GET /v1/board/work/trains': RouteHandler;
} {
  return {
    'GET /v1/board/work/trains': async () =>
      await answer(async () => WorkTrainsReportSchema.parse(await trains.read())),
  };
}
