import { ApiError } from '@ferretry/kernel/contract';
import { implementDaemon, serveEndpoints } from '@ferretry/kernel/manifest';
import { CardIdSchema, type TaskId } from '@ferretry/plugin-board/contract';
import { DoraEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { WeeksReader } from './lib/weeks.ts';
import { WishReader } from './lib/wish.ts';

const taskIn = (text: string | undefined): TaskId => {
  const id = CardIdSchema.safeParse(text);
  if (!id.success) throw new ApiError(400, 'a task id is needed, such as F12', 'invalid_task_id');
  return id.data;
};

/** DORA (daemon half): two reads, worked out when they are asked for. No state, no job, no hook. */
export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const board = () => uses.board.current();
    const wishes = new WishReader({
      board,
      ferrets: needs.ferrets,
      asks: needs.asks,
      usage: () => uses.usage.current(),
      nowMs: () => kernel.clock.nowMs(),
    });
    const weeks = new WeeksReader({ board, asks: needs.asks, nowMs: () => kernel.clock.nowMs() });
    return {
      routes: serveEndpoints(DoraEndpoints, {
        wish: async ({ params }) => await wishes.read(taskIn(params.taskId)),
        weeks: async ({ params }) => await weeks.read(taskIn(params.taskId)),
      }),
    };
  },
});
