import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { route, verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('POST /v1/worktrees/trash', {
      minimum: 'operator',
      caller: 'any',
      capability: { capability: CAPABILITIES.filesystem, axis: 'configure' },
      noStore: true,
      guard: 'secrets',
      audit: { skip: 'moves selected work paths into local trash; the response names the retained paths' },
      idempotent: { via: 'kernel', reconcile: 'GET /v1/worktrees' },
    }),
  ],
  cli: [
    verb('rm <paths...>', {
      summary: 'move paths in your own Ferretry-made work folder to trash for seven days',
      args: [{ name: 'paths', help: 'files, links or folders inside your work folder', variadic: true }],
      options: [
        { flag: '--json', help: 'print the moved paths and refusals as JSON' },
        { flag: '-r', help: 'accepted, not needed' },
        { flag: '-f', help: 'accepted, not needed' },
        { flag: '-rf', help: 'accepted, not needed' },
      ],
    }),
  ],
});
