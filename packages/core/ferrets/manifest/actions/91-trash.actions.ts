import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { HARDENED_GIT_ARGUMENTS } from '@ferretry/kernel/contract';
import { route, verb } from '@ferretry/kernel/manifest';
import { gitEnvironment } from '../../contract/tree-git.ts';
import { fragment } from '../kit.ts';

/** The additional, exact read used to refuse Git's hidden tracked paths. */
export const TRASH_GIT_READS = [
  { program: 'git', args: [...HARDENED_GIT_ARGUMENTS, 'ls-files', '-v', '-z'], env: gitEnvironment({}, true) },
];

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
      options: [{ flag: '--json', help: 'print the moved paths and refusals as JSON' }],
    }),
  ],
});
