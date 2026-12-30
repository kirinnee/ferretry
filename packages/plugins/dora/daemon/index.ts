import { ApiError } from '@ferretry/kernel/contract';
import { implementDaemon, serveEndpoints } from '@ferretry/kernel/manifest';
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { DoraEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { WishReader } from './lib/wish.ts';

/** DORA (daemon half): one read, worked out when it is asked for. No state, no job, no hook. */
export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const wishes = new WishReader({
      board: () => uses.board.current(),
      ferrets: needs.ferrets,
      asks: needs.asks,
      usage: () => uses.usage.current(),
      nowMs: () => kernel.clock.nowMs(),
    });
    return {
      routes: serveEndpoints(DoraEndpoints, {
        wish: async ({ params }) => {
          const id = CardIdSchema.safeParse(params.taskId);
          if (!id.success) throw new ApiError(400, 'a task id is needed, such as F12', 'invalid_task_id');
          return await wishes.read(id.data);
        },
      }),
    };
  },
});
