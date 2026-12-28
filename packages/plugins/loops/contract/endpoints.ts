import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import {
  WatchApproveRequestSchema,
  WatchRowSchema,
  WatchStartRequestSchema,
  WatchStopRequestSchema,
} from './watch-wire.ts';

/** Words and a few numbers: bounded far below the daemon's own ceiling. */
const text = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: MAX_TEXT_BODY_BYTES });
const task = { task: 'task id' };

/** A task's watch, once: the daemon half serves these rows, and the app and `fy` call them. The routes of loops are the `rounds` plugin's. */
export const WatchEndpoints = endpoints({
  watch: endpoint('GET /v1/watches/:task', { response: WatchRowSchema, names: task }),
  startWatch: endpoint('POST /v1/watches/:task', {
    ...text(WatchStartRequestSchema),
    response: WatchRowSchema,
    names: task,
  }),
  approveWatch: endpoint('POST /v1/watches/:task/approve', {
    ...text(WatchApproveRequestSchema),
    response: WatchRowSchema,
    names: task,
  }),
  stopWatch: endpoint('POST /v1/watches/:task/stop', {
    ...text(WatchStopRequestSchema),
    response: WatchRowSchema,
    names: task,
  }),
  /** "I cured it": what was told is forgotten, so the lead hears at once when a check finds something again. */
  heardWatch: endpoint('POST /v1/watches/:task/heard', { response: WatchRowSchema, names: task }),
});
