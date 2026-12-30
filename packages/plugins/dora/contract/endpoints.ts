import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { WeeksSchema } from './weeks.ts';
import { WishSchema } from './wish.ts';

export const DoraEndpoints = endpoints({
  /** Where the time and the money of one task went (`contract/wish.ts`). */
  wish: endpoint('GET /v1/dora/tasks/:taskId', { response: WishSchema, names: { taskId: 'task id' } }),
  /** How the last weeks went in the project this task is in (`contract/weeks.ts`). */
  weeks: endpoint('GET /v1/dora/tasks/:taskId/weeks', { response: WeeksSchema, names: { taskId: 'task id' } }),
});
