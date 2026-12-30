import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { WishSchema } from './wish.ts';

export const DoraEndpoints = endpoints({
  /** Where the time and the money of one task went (`contract/wish.ts`). */
  wish: endpoint('GET /v1/dora/tasks/:taskId', { response: WishSchema, names: { taskId: 'task id' } }),
});
