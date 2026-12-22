import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { route, verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('GET /v1/worktrees/trash', {
      minimum: 'operator',
      caller: 'person',
      capability: { capability: CAPABILITIES.filesystem, axis: 'configure' },
      noStore: true,
      audit: { skip: 'a read of retained work folders' },
      guard: { none: 'paths, branches and retention dates, no file contents' },
    }),
    route('POST /v1/worktrees/restore', {
      minimum: 'operator',
      caller: 'person',
      capability: { capability: CAPABILITIES.filesystem, axis: 'configure' },
      noStore: true,
      naturallyIdempotent: 'a completed restore is refused without moving anything again',
      audit: { skip: 'undoing a retained quarantine preserves every file and the existing branch' },
      guard: { none: 'a restored boolean, no file contents' },
    }),
  ],
  cli: [
    verb('worktree trash', {
      summary: 'list work folders retained for seven days',
      args: [],
      options: [{ flag: '--json', help: 'print the protocol payload' }],
    }),
    verb('worktree restore <path>', {
      summary: 'put a retained work folder and its Git registration back',
      args: [{ name: 'path', help: 'the original path from fy worktree trash' }],
      options: [],
    }),
  ],
});
